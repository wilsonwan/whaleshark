package main

import (
	"errors"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"syscall"
	"unsafe"

	"golang.org/x/sys/unix"
)

// These say where to find names, and can change while the program runs.
var nameFiles = []string{"/etc/resolv.conf", "/etc/hosts", "/etc/nsswitch.conf"}

// tailscalePorts are what Tailscale needs of TCP, and 53 is for long answers of a name server.
var tailscalePorts = []uint16{443, 80, 53}

var errKernel = errors.New("the kernel cannot keep the program in")

type landlockRules struct{ files, ports uint64 }

type landlockFile struct {
	access uint64
	folder int32
}

type landlockPort struct{ access, port uint64 }

// landlockRulePort is LANDLOCK_RULE_NET_PORT, which the library does not name.
const landlockRulePort = 2

func landlockVersion() int {
	version, _, failed := unix.Syscall(unix.SYS_LANDLOCK_CREATE_RULESET, 0, 0, unix.LANDLOCK_CREATE_RULESET_VERSION)
	if failed != 0 {
		return 0
	}
	return int(version)
}

// leastLandlock is the version of Linux 6.7, the first that can limit the ports of TCP.
const leastLandlock = 4

// rulesFor is all that a kernel with this version of Landlock can refuse.
func rulesFor(version int) landlockRules {
	const first = unix.LANDLOCK_ACCESS_FS_MAKE_SYM<<1 - 1
	rules := landlockRules{
		files: first | unix.LANDLOCK_ACCESS_FS_REFER | unix.LANDLOCK_ACCESS_FS_TRUNCATE,
		ports: unix.LANDLOCK_ACCESS_NET_BIND_TCP | unix.LANDLOCK_ACCESS_NET_CONNECT_TCP,
	}
	if version >= 5 {
		rules.files |= unix.LANDLOCK_ACCESS_FS_IOCTL_DEV
	}
	return rules
}

func landlock(folder string, ports []uint16) (int, error) {
	version := landlockVersion()
	if version < leastLandlock {
		return 0, errKernel
	}
	rules := rulesFor(version)
	set, _, failed := unix.Syscall(unix.SYS_LANDLOCK_CREATE_RULESET, uintptr(unsafe.Pointer(&rules)), unsafe.Sizeof(rules), 0)
	if failed != 0 {
		return 0, failed
	}
	defer unix.Close(int(set))
	add := func(kind uintptr, rule unsafe.Pointer) error {
		if _, _, failed := unix.Syscall6(unix.SYS_LANDLOCK_ADD_RULE, set, kind, uintptr(rule), 0, 0, 0); failed != 0 {
			return failed
		}
		return nil
	}
	allow := func(path string, access uint64) error {
		opened, err := unix.Open(path, unix.O_PATH|unix.O_CLOEXEC, 0)
		if err != nil {
			return err
		}
		defer unix.Close(opened)
		return add(unix.LANDLOCK_RULE_PATH_BENEATH, unsafe.Pointer(&landlockFile{access & rules.files, int32(opened)}))
	}
	const ownFolder = unix.LANDLOCK_ACCESS_FS_READ_FILE | unix.LANDLOCK_ACCESS_FS_READ_DIR |
		unix.LANDLOCK_ACCESS_FS_WRITE_FILE | unix.LANDLOCK_ACCESS_FS_TRUNCATE |
		unix.LANDLOCK_ACCESS_FS_MAKE_REG | unix.LANDLOCK_ACCESS_FS_MAKE_DIR |
		unix.LANDLOCK_ACCESS_FS_REMOVE_FILE | unix.LANDLOCK_ACCESS_FS_REMOVE_DIR |
		unix.LANDLOCK_ACCESS_FS_REFER
	if err := allow(folder, ownFolder); err != nil {
		return 0, err
	}
	for _, file := range nameFiles {
		if err := allow(file, unix.LANDLOCK_ACCESS_FS_READ_FILE); err != nil && !errors.Is(err, unix.ENOENT) {
			return 0, err
		}
	}
	for _, port := range ports {
		rule := landlockPort{unix.LANDLOCK_ACCESS_NET_CONNECT_TCP, uint64(port)}
		if err := add(landlockRulePort, unsafe.Pointer(&rule)); err != nil {
			return 0, err
		}
	}
	if _, _, failed := syscall.AllThreadsSyscall(unix.SYS_LANDLOCK_RESTRICT_SELF, set, 0, 0); failed != 0 {
		return 0, failed
	}
	return version, nil
}

const (
	loadWord    = unix.BPF_LD | unix.BPF_W | unix.BPF_ABS
	jumpIfEqual = unix.BPF_JMP | unix.BPF_JEQ | unix.BPF_K
	jumpIfAny   = unix.BPF_JMP | unix.BPF_JSET | unix.BPF_K
	keepBits    = unix.BPF_ALU | unix.BPF_AND | unix.BPF_K
	giveBack    = unix.BPF_RET | unix.BPF_K

	// kindOfSocket are the bits of a socket's type that are no flags.
	kindOfSocket = 0xf

	refuse     = unix.SECCOMP_RET_ERRNO | uint32(unix.EPERM)
	notPresent = unix.SECCOMP_RET_ERRNO | uint32(unix.ENOSYS)

	// Where the kernel shows a filter the number of a call and the processor.
	callAt      = 0
	processorAt = 4
)

// argumentAt is where a filter finds the low half of an argument.
func argumentAt(index int) uint32 { return uint32(16 + 8*index) }

type step = unix.SockFilter

func load(at uint32) step             { return step{Code: loadWord, K: at} }
func give(result uint32) step         { return step{Code: giveBack, K: result} }
func equal(value uint32, no int) step { return step{Code: jumpIfEqual, Jf: uint8(no), K: value} }

func answered(call, result uint32) []step {
	return []step{equal(call, 1), give(result)}
}

// only allows a call when the argument has one of the values.
func only(call uint32, argument int, values ...uint32) []step {
	steps := []step{equal(call, len(values)+3), load(argumentAt(argument))}
	for at, value := range values {
		steps = append(steps, step{Code: jumpIfEqual, Jt: uint8(len(values) - at), K: value})
	}
	return append(steps, give(refuse), give(unix.SECCOMP_RET_ALLOW))
}

func with(call uint32, argument int, bits, present, absent uint32) []step {
	return []step{
		equal(call, 4), load(argumentAt(argument)),
		{Code: jumpIfAny, Jf: 1, K: bits}, give(present), give(absent),
	}
}

// sockets allows TCP, UDP and the questions about the network's routes. Landlock limits the ports of
// plain TCP alone, so no other kind of connection may exist.
func sockets() []step {
	return []step{
		equal(unix.SYS_SOCKET, 16), load(argumentAt(0)),
		{Code: jumpIfEqual, Jt: 4, K: unix.AF_INET}, {Code: jumpIfEqual, Jt: 3, K: unix.AF_INET6},
		{Code: jumpIfEqual, Jf: 10, K: unix.AF_NETLINK}, load(argumentAt(2)),
		{Code: jumpIfEqual, Jt: 9, Jf: 8, K: unix.NETLINK_ROUTE},
		load(argumentAt(1)), {Code: keepBits, K: kindOfSocket},
		{Code: jumpIfEqual, Jt: 1, K: unix.SOCK_STREAM}, {Code: jumpIfEqual, Jf: 4, K: unix.SOCK_DGRAM},
		load(argumentAt(2)),
		{Code: jumpIfEqual, Jt: 3, K: 0}, {Code: jumpIfEqual, Jt: 2, K: unix.IPPROTO_TCP},
		{Code: jumpIfEqual, Jt: 1, K: unix.IPPROTO_UDP},
		give(refuse), give(unix.SECCOMP_RET_ALLOW),
	}
}

// options allows every option of a socket but the one that makes another protocol of its TCP.
func options() []step {
	return []step{
		equal(unix.SYS_SETSOCKOPT, 6), load(argumentAt(1)), equal(unix.IPPROTO_TCP, 3),
		load(argumentAt(2)), equal(unix.TCP_ULP, 1), give(refuse), give(unix.SECCOMP_RET_ALLOW),
	}
}

func filter(self uint32, other uint32) []step {
	const allow = unix.SECCOMP_RET_ALLOW
	steps := []step{
		load(processorAt), {Code: jumpIfEqual, Jt: 1, K: processor}, give(unix.SECCOMP_RET_KILL_PROCESS),
		load(callAt),
	}
	for _, call := range slices.Concat(commonCalls, processorCalls) {
		steps = append(steps, answered(call, allow)...)
	}
	for _, call := range refusedCalls {
		steps = append(steps, answered(call, refuse)...)
	}
	for _, call := range []uint32{unix.SYS_CLONE3, unix.SYS_IO_URING_SETUP} {
		steps = append(steps, answered(call, notPresent)...)
	}
	return slices.Concat(steps,
		with(unix.SYS_CLONE, 0, unix.CLONE_THREAD, allow, refuse),
		with(unix.SYS_MMAP, 2, unix.PROT_EXEC, refuse, allow),
		with(unix.SYS_MPROTECT, 2, unix.PROT_EXEC, refuse, allow),
		only(unix.SYS_TGKILL, 0, self),
		only(unix.SYS_PRLIMIT64, 0, 0),
		only(unix.SYS_PRCTL, 0, unix.PR_SET_VMA),
		only(unix.SYS_IOCTL, 1, ioctls...),
		only(unix.SYS_FCNTL, 1, fcntls...),
		// With this flag, sending bytes connects a socket too.
		with(unix.SYS_SENDTO, 3, unix.MSG_FASTOPEN, refuse, allow),
		with(unix.SYS_SENDMSG, 2, unix.MSG_FASTOPEN, refuse, allow),
		with(unix.SYS_SENDMMSG, 3, unix.MSG_FASTOPEN, refuse, allow),
		sockets(),
		options(),
		[]step{give(other)},
	)
}

// filtered says whether the filter holds for every thread. The kernel answers with the number of a
// thread when that one kept it from being so.
func filtered(result uintptr, failed syscall.Errno) error {
	if failed != 0 {
		return failed
	}
	if result != 0 {
		return errKernel
	}
	return nil
}

func seccomp() error {
	steps := filter(uint32(os.Getpid()), otherCalls)
	program := unix.SockFprog{Len: uint16(len(steps)), Filter: &steps[0]}
	result, _, failed := unix.Syscall(unix.SYS_SECCOMP, unix.SECCOMP_SET_MODE_FILTER, unix.SECCOMP_FILTER_FLAG_TSYNC, uintptr(unsafe.Pointer(&program)))
	runtime.KeepAlive(steps)
	return filtered(result, failed)
}

// closeIn keeps the whole program to its folder and to these TCP ports, for good. It returns the
// version of Landlock.
func closeIn(folder string, ports []uint16) (int, error) {
	if _, _, failed := syscall.AllThreadsSyscall6(unix.SYS_PRCTL, unix.PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0, 0); failed != 0 {
		return 0, failed
	}
	version, err := landlock(folder, ports)
	if err != nil {
		return 0, err
	}
	return version, seccomp()
}

// closedPort is one that Tailscale does not need, on this computer.
var closedPort = unix.SockaddrInet4{Port: 1, Addr: [4]byte{127, 0, 0, 1}}

func onSocket(protocol int, use func(socket int) error) error {
	socket, err := unix.Socket(unix.AF_INET, unix.SOCK_STREAM|unix.SOCK_CLOEXEC, protocol)
	if err != nil {
		return err
	}
	defer unix.Close(socket)
	return use(socket)
}

// prove tries what the cage refuses, and says for each try "worked" or how it was refused.
func prove(home string) map[string]string {
	outcome := func(err error) string {
		var code syscall.Errno
		if err == nil {
			return "worked"
		}
		if errors.As(err, &code) {
			return unix.ErrnoName(code)
		}
		return "failed"
	}
	_, read := os.ReadFile(filepath.Join(home, "secret"))
	_, list := os.ReadDir(home)
	_, connect := net.Dial("unix", filepath.Join(home, "socket"))
	listener, listen := net.Listen("tcp", "127.0.0.1:0")
	if listen == nil {
		listener.Close()
	}
	reach := onSocket(0, func(socket int) error { return unix.Connect(socket, &closedPort) })
	fast := onSocket(0, func(socket int) error { return unix.Sendto(socket, []byte("x"), unix.MSG_FASTOPEN, &closedPort) })
	protocol := onSocket(unix.IPPROTO_MPTCP, func(int) error { return nil })
	_, run := syscall.ForkExec("/proc/self/exe", []string{"exe"}, nil)
	return map[string]string{
		"read":     outcome(read),
		"list":     outcome(list),
		"write":    outcome(os.WriteFile(filepath.Join(home, "written"), nil, 0o600)),
		"run":      outcome(run),
		"connect":  outcome(connect),
		"listen":   outcome(listen),
		"reach":    outcome(reach),
		"fast":     outcome(fast),
		"protocol": outcome(protocol),
		"signal":   outcome(unix.Kill(os.Getppid(), 0)),
	}
}
