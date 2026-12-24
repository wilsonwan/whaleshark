// The way for guests from outside: a device of its own in the Tailscale network of a person, which
// passes the connections of guests to the server over the pipes that it was started with.
package main

import (
	"crypto/x509"
	"errors"
	"io"
	"log"
	"os"
	"runtime/debug"
	"sync"
	"syscall"

	"tailscale.com/version"
)

const memory = 128 << 20

// release is the version of Whaleshark that this program belongs to. The build sets it.
var release = "0.0.0"

func main() {
	// Tailscale reads variables before main begins.
	if len(os.Environ()) > 0 {
		if err := syscall.Exec("/proc/self/exe", os.Args, nil); err != nil {
			os.Exit(1)
		}
	}
	log.SetOutput(io.Discard)
	debug.SetMemoryLimit(memory)

	speaker := &speaker{to: os.Stdout, lost: func() { os.Exit(1) }}
	var once sync.Once
	end := func(reason why) {
		once.Do(func() {
			speaker.say(cannotAnswer{"cannot", reason})
			os.Exit(1)
		})
		select {}
	}

	edition, ok := thisEdition(os.Args[1:])
	if !ok {
		os.Exit(2)
	}
	machine, err := thisMachine()
	if err != nil {
		end(noFolder)
	}
	folder, err := openFolder(edition.folder, machine)
	if errors.Is(err, errTaken) {
		end(takenFolder)
	}
	if err != nil {
		end(noFolder)
	}
	// Go keeps the trusted certificates from here on, so the cage need not show where they lie.
	_, _ = x509.SystemCertPool()
	if silence() != nil {
		end(noCage)
	}
	landlock, err := closeIn(folder.path, edition.ports)
	if err != nil {
		end(noCage)
	}

	w := &way{
		edition: edition, folder: folder, speaker: speaker, end: end,
		orders: make(chan order), done: make(chan func()),
	}
	w.visitors = newVisitors(speaker, func() { end(brokenRule) })
	speaker.say(readyAnswer{
		Kind: "ready", Pid: os.Getpid(), Version: release, Tailscale: version.Short(),
		Built: edition.built.UnixMilli(), Landlock: landlock, Device: folder.known, Moved: folder.moved,
	})
	w.run(os.Stdin)
}
