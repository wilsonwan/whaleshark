package main

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/sys/unix"
)

const (
	lockName   = "lock"
	markName   = "mark"
	deviceName = "device"
)

var (
	errFolder = errors.New("the folder is not one that only this user can read")
	errTaken  = errors.New("another program uses the folder")
)

// folder holds the device of this computer in Tailscale: its key and its certificates.
type folder struct {
	path string
	mark string
	// lock is the open file that keeps other programs out until this one ends.
	lock int
	// known says that the folder holds a device that was signed in here.
	known bool
	// moved says that the folder came from elsewhere, so that its device was forgotten.
	moved bool
}

// openFolder takes the folder for this program until it ends. A key that was copied here with its
// folder is removed, because two computers must not be the same device. That finds copies that were
// made by accident, as with a backup. The key itself is not bound to this computer.
func openFolder(path, machine string) (*folder, error) {
	var about unix.Stat_t
	if !filepath.IsAbs(path) {
		return nil, errFolder
	}
	path, err := filepath.EvalSymlinks(path)
	if err != nil {
		return nil, err
	}
	if err := unix.Lstat(path, &about); err != nil {
		return nil, err
	}
	if about.Mode&unix.S_IFMT != unix.S_IFDIR || about.Mode&0o077 != 0 || int(about.Uid) != os.Getuid() {
		return nil, errFolder
	}
	lock, err := unix.Open(filepath.Join(path, lockName), unix.O_CREAT|unix.O_RDWR|unix.O_CLOEXEC|unix.O_NOFOLLOW, 0o600)
	if err != nil {
		return nil, err
	}
	if err := unix.Flock(lock, unix.LOCK_EX|unix.LOCK_NB); err != nil {
		unix.Close(lock)
		if errors.Is(err, unix.EWOULDBLOCK) {
			return nil, errTaken
		}
		return nil, err
	}
	mark, err := markOf(path, machine)
	if err != nil {
		return nil, err
	}
	f := &folder{path: path, mark: mark, lock: lock}
	_, err = os.Lstat(f.device())
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return f, nil
	case err != nil:
		return nil, err
	}
	text, err := os.ReadFile(filepath.Join(path, markName))
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	if string(text) == mark {
		f.known = true
		return f, nil
	}
	f.moved = true
	return f, f.forget()
}

func (f *folder) device() string { return filepath.Join(f.path, deviceName) }

// begin makes the place for the key of a new device.
func (f *folder) begin() error {
	if err := os.WriteFile(filepath.Join(f.path, markName), []byte(f.mark), 0o600); err != nil {
		return err
	}
	return os.MkdirAll(f.device(), 0o700)
}

func (f *folder) forget() error {
	f.known = false
	return os.RemoveAll(f.device())
}

// markOf is another one for a copy of the folder, which has another inode or another time of birth.
// A copy of the whole disk has the same.
func markOf(path, machine string) (string, error) {
	var about unix.Statx_t
	if err := unix.Statx(unix.AT_FDCWD, path, unix.AT_SYMLINK_NOFOLLOW, unix.STATX_INO|unix.STATX_BTIME, &about); err != nil {
		return "", err
	}
	text := fmt.Sprintf("%s\n%s\n%d\n%d.%09d", machine, path, about.Ino, about.Btime.Sec, about.Btime.Nsec)
	return fmt.Sprintf("%x\n", sha256.Sum256([]byte(text))), nil
}

func thisMachine() (string, error) {
	for _, file := range []string{"/etc/machine-id", "/var/lib/dbus/machine-id"} {
		text, err := os.ReadFile(file)
		if err == nil && len(strings.TrimSpace(string(text))) >= 32 {
			return strings.TrimSpace(string(text)), nil
		}
	}
	return "", errors.New("this computer has no machine-id")
}
