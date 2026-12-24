//go:build waytest

package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"math/big"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"golang.org/x/sys/unix"
	"tailscale.com/client/local"
)

const testControl = "http://127.0.0.1:"

// otherCalls ends the test program with the number of a call that the cage does not name.
const otherCalls = unix.SECCOMP_RET_TRAP

type testSettings struct {
	Control string   `json:"control"`
	Ports   []uint16 `json:"ports"`
	Built   int64    `json:"built"`
	// Refusals is how many certificates are refused at first.
	Refusals int `json:"refusals"`
	// Silence and Unread are in milliseconds, or 0 for those of the program that people get.
	Silence int64 `json:"silence"`
	Unread  int64 `json:"unread"`
}

func thisEdition(args []string) (edition, bool) {
	var settings testSettings
	if len(args) != 2 || json.Unmarshal([]byte(args[1]), &settings) != nil || !strings.HasPrefix(settings.Control, testControl) {
		return edition{}, false
	}
	issuer, key := testIssuer()
	roots := x509.NewCertPool()
	roots.AddCert(issuer)
	refusals := settings.Refusals
	limit := func(given int64, usual time.Duration) time.Duration {
		if given == 0 {
			return usual
		}
		return time.Duration(given) * time.Millisecond
	}
	return edition{
		folder:  args[0],
		control: settings.Control,
		ports:   settings.Ports,
		built:   time.UnixMilli(settings.Built),
		pause:   100 * time.Millisecond,
		silence: limit(settings.Silence, silenceTime),
		unread:  limit(settings.Unread, unreadTime),
		roots:   roots,
		certificate: func(_ context.Context, _ *local.Client, name string) ([]byte, []byte, error) {
			if refusals > 0 {
				refusals--
				return nil, nil, errors.New("refused by the test")
			}
			root := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: issuer.Raw})
			if err := os.WriteFile(filepath.Join(args[0], "issuer.pem"), root, 0o600); err != nil {
				return nil, nil, err
			}
			return testCertificate(issuer, key, name)
		},
	}, true
}

func testIssuer() (*x509.Certificate, *ecdsa.PrivateKey) {
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	about := &x509.Certificate{
		SerialNumber: big.NewInt(1), IsCA: true, BasicConstraintsValid: true,
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
	}
	raw, _ := x509.CreateCertificate(rand.Reader, about, about, &key.PublicKey, key)
	issuer, _ := x509.ParseCertificate(raw)
	return issuer, key
}

func testCertificate(issuer *x509.Certificate, issuerKey *ecdsa.PrivateKey, name string) ([]byte, []byte, error) {
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	about := &x509.Certificate{
		SerialNumber: big.NewInt(2), DNSNames: []string{name},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
	}
	raw, err := x509.CreateCertificate(rand.Reader, about, issuer, &key.PublicKey, issuerKey)
	if err != nil {
		return nil, nil, err
	}
	private, err := x509.MarshalPKCS8PrivateKey(key)
	return pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: raw}),
		pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: private}), err
}

func linkFromTailscale(link *url.URL) bool {
	return link.Scheme == "https" && link.Host == "login.tailscale.com" || strings.HasPrefix(link.String(), testControl)
}

func silence() error { return nil }
