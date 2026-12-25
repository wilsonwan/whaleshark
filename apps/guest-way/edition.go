package main

import (
	"context"
	"crypto/x509"
	"time"

	"tailscale.com/client/local"
)

const (
	silenceTime = time.Minute
	unreadTime  = 30 * time.Second
)

// edition is what differs between the program that people get and the one of the tests, which
// refuses to start unless it is given a control server on this computer.
type edition struct {
	folder string
	// control is the address of the control server, or "" for that of Tailscale.
	control string
	ports   []uint16
	built   time.Time
	// pause is how long to wait after the first certificate that was refused.
	pause time.Duration
	// silence is how long the server may say nothing while somebody may come in, and unread how long
	// it may leave something unread.
	silence, unread time.Duration
	// roots are who may sign the certificate, or nil for those that this computer trusts.
	roots       *x509.CertPool
	certificate func(ctx context.Context, tailscale *local.Client, name string) (certificate, key []byte, err error)
}
