//go:build !waytest

package main

import (
	"context"
	"net/url"
	"strconv"
	"time"

	"golang.org/x/sys/unix"
	"tailscale.com/client/local"
)

// otherCalls is what a call gets that the cage does not name.
const otherCalls = refuse

// built is when the source of this program was committed, in seconds since 1970. The build sets it.
var built string

func thisEdition(args []string) (edition, bool) {
	seconds, err := strconv.ParseInt(built, 10, 64)
	if err != nil || len(args) != 1 {
		return edition{}, false
	}
	return edition{
		folder: args[0],
		ports:  tailscalePorts,
		built:  time.Unix(seconds, 0),
		pause:  2 * time.Minute, silence: silenceTime, unread: unreadTime,
		certificate: func(ctx context.Context, tailscale *local.Client, name string) ([]byte, []byte, error) {
			return tailscale.CertPair(ctx, name)
		},
	}, true
}

func linkFromTailscale(link *url.URL) bool {
	return link.Scheme == "https" && link.Host == "login.tailscale.com"
}

// silence throws away what the libraries write of themselves, and what Go says of a crash.
func silence() error {
	nowhere, err := unix.Open("/dev/null", unix.O_WRONLY|unix.O_CLOEXEC, 0)
	if err != nil {
		return err
	}
	defer unix.Close(nowhere)
	return unix.Dup3(nowhere, 2, 0)
}
