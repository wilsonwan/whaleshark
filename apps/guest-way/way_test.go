//go:build waytest

package main

import (
	"bytes"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"gvisor.dev/gvisor/pkg/tcpip/transport/tcp"
	"tailscale.com/tailcfg"
	"tailscale.com/tailcfg/nodecap"
)

func number(answer said, name string) uint32 { return uint32(answer[name].(float64)) }

// serve answers one visit as the server would, and returns what came with it.
func (p *running) serve(reply string) (connection said, got string) {
	p.t.Helper()
	connection = p.wait(said{"kind": "connection"})
	select {
	case came := <-p.pieces:
		if came.connection != number(connection, "connection") {
			p.t.Fatalf("bytes of %d, not of %v", came.connection, connection)
		}
		p.say(order{Kind: "sent", Connection: came.connection, Bytes: len(came.bytes)})
		p.data(came.connection, []byte(reply))
		p.say(order{Kind: "close", Connection: came.connection})
		return connection, string(came.bytes)
	case <-time.After(patience):
		p.t.Fatal("no bytes came")
		return nil, ""
	}
}

func talk(t *testing.T, conn net.Conn, err error, words string) string {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if _, err := io.WriteString(conn, words); err != nil {
		t.Fatal(err)
	}
	got, err := io.ReadAll(conn)
	if err != nil {
		t.Fatal(err)
	}
	return string(got)
}

func TestTheWholeNetworkMayComeAndNobodyElse(t *testing.T) {
	t.Parallel()
	net, folder := openTailnet(t), privateFolder(t)
	p := signedIn(t, net, folder, net.settings())
	if port := p.opened(network); port != 443 {
		t.Fatalf("port %d", port)
	}
	visitor := newGuest(t, net, folder)

	answered := make(chan string, 1)
	go func() {
		conn, err := visitor.inside(443)
		answered <- talk(t, conn, err, "a kite")
	}()
	connection, got := p.serve("a red kite")
	address := net.Node(visitor.key).Addresses[0].Addr().String()
	if got != "a kite" || connection["address"] != address || connection["own"] != false {
		t.Fatalf("%v sent %q, not %s", connection, got, address)
	}
	if reply := <-answered; reply != "a red kite" {
		t.Fatalf("the visitor got %q", reply)
	}

	p.say(order{Kind: "look", N: 7})
	p.wait(said{"kind": "serves", "n": 7, "to": network, "port": 443, "exact": true})

	p.say(order{Kind: "visit", N: 8, Ask: []byte("who is there")})
	connection, got = p.serve("number 4711")
	if got != "who is there" || connection["own"] != true {
		t.Fatalf("%v sent %q", connection, got)
	}
	if visited := p.wait(said{"kind": "visited", "n": 8}); visited["got"] != "bnVtYmVyIDQ3MTE=" {
		t.Fatalf("the visit brought %v", visited)
	}

	p.say(order{Kind: "shut"})
	p.wait(said{"kind": "shut", "why": asked})
	if conn, err := visitor.inside(443); err == nil {
		conn.Close()
		t.Fatal("somebody came in after it was shut")
	}
	p.say(order{Kind: "visit", N: 9, Ask: []byte("who is there")})
	p.wait(said{"kind": "visited", "n": 9, "problem": "shut"})
}

func TestAnyoneMayComeUntilItIsShut(t *testing.T) {
	t.Parallel()
	net, folder := openTailnet(t), privateFolder(t)
	p := signedIn(t, net, folder, net.settings())
	p.opened(anyone)
	visitor := newServersOfTailscale(t, net, folder)
	for from, want := range map[string]string{"203.0.113.9:1234": "203.0.113.9", "[2001:db8::7]:99": "2001:db8::7"} {
		answered := make(chan string, 1)
		go func() {
			conn, err := visitor.outsideSoon(from, 443)
			answered <- talk(t, conn, err, "a kite")
		}()
		if connection, got := p.serve("a red kite"); got != "a kite" || connection["address"] != want || connection["own"] != false {
			t.Fatalf("%v sent %q", connection, got)
		}
		if reply := <-answered; reply != "a red kite" {
			t.Fatalf("the visitor got %q", reply)
		}
	}
	p.say(order{Kind: "look", N: 1})
	p.wait(said{"kind": "serves", "to": anyone, "port": 443, "exact": true})

	p.opened(network)
	if conn, err := visitor.outside("203.0.113.9:1234", 443); err == nil {
		conn.Close()
		t.Fatal("somebody came in from the internet after the choice changed")
	}
	p.opened(anyone)
	p.say(order{Kind: "shut"})
	p.wait(said{"kind": "shut"})
	p.say(order{Kind: "look", N: 2})
	p.wait(said{"kind": "serves", "to": "", "port": 0, "exact": true})
	if conn, err := visitor.outside("203.0.113.9:1234", 443); err == nil {
		conn.Close()
		t.Fatal("somebody came in after it was shut")
	}
}

func TestWhatTheNetworkDoesNotAllowIsNamedWithItsPage(t *testing.T) {
	t.Parallel()
	net, folder := newTailnet(t), privateFolder(t)
	p := signedIn(t, net, folder, net.settings())
	p.open(network, guestName)
	p.wait(said{"kind": "shut", "why": needsHTTPS, "link": namesPage})

	net.allow(t, nodecap.HTTPS)
	p.wait(said{"kind": "state", "https": true})
	n := p.open(anyone, guestName)
	p.wait(said{"kind": "shut", "n": n, "why": needsFunnel, "link": rulesPage})
	p.opened(network)

	net.allow(t, nodecap.HTTPS, nodecap.Funnel, nodecap.FunnelPorts+"?ports=22")
	p.wait(said{"kind": "state", "funnel": true})
	p.open(anyone, guestName)
	p.wait(said{"kind": "shut", "why": noPort, "link": rulesPage})

	net.allow(t, nodecap.HTTPS, nodecap.Funnel, nodecap.FunnelPorts+"?ports=8443")
	for port := any(nil); port == nil; {
		p.open(anyone, guestName)
		if port = (<-p.answers)["port"]; port != nil && port != 8443.0 {
			t.Fatalf("port %v", port)
		}
		time.Sleep(100 * time.Millisecond)
	}
}

// changes are those that a person did not agree to.
var changes = map[string]struct {
	change func(*testing.T, *tailnet)
	why    why
}{
	"another name": {func(t *testing.T, n *tailnet) {
		n.change(t, func(node *tailcfg.Node) { node.Name = "other." + domain + "." })
	}, otherName},
	"a name that is none": {func(t *testing.T, n *tailnet) {
		n.change(t, func(node *tailcfg.Node) { node.Name = "a_kite." + domain + "." })
	}, otherName},
	"no certificates": {func(t *testing.T, n *tailnet) {
		n.allow(t, nodecap.Funnel, allFunnelPorts)
	}, needsHTTPS},
	"no way from the internet": {func(t *testing.T, n *tailnet) {
		n.allow(t, nodecap.HTTPS, allFunnelPorts)
	}, needsFunnel},
	"another port": {func(t *testing.T, n *tailnet) {
		n.allow(t, nodecap.HTTPS, nodecap.Funnel, nodecap.FunnelPorts+"?ports=10000")
	}, noPort},
	"signed out": {func(t *testing.T, n *tailnet) {
		n.SetExpireAllNodes(true)
	}, signedOut},
}

func TestTheGateClosesWhenSomethingChangesThatNobodyAgreedTo(t *testing.T) {
	t.Parallel()
	for name, each := range changes {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			net, folder := openTailnet(t), privateFolder(t)
			p := signedIn(t, net, folder, net.settings())
			p.opened(anyone)
			visitor := newGuest(t, net, folder)
			conn, err := visitor.inside(443)
			if err != nil {
				t.Fatal(err)
			}
			defer conn.Close()
			p.wait(said{"kind": "connection"})
			each.change(t, net)
			p.wait(said{"kind": "close", "connection": 1})
			p.wait(said{"kind": "shut", "why": each.why})
			if _, err := conn.Read(make([]byte, 1)); err == nil {
				t.Fatal("the visitor is still connected")
			}
			p.say(order{Kind: "look", N: 1})
			p.wait(said{"kind": "serves", "to": "", "exact": true})
		})
	}
}

func TestTheWaitForACertificateEndsWhenSomethingChangesThatNobodyAgreedTo(t *testing.T) {
	t.Parallel()
	for name, each := range changes {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			net := openTailnet(t)
			settings := net.settings()
			settings.Refusals = 1000
			p := signedIn(t, net, privateFolder(t), settings)
			n := p.open(anyone, guestName)
			p.wait(said{"kind": "certificate", "failed": 1})
			each.change(t, net)
			p.wait(said{"kind": "shut", "n": n, "why": each.why})
			// One may have been asked for at this very moment. The next would follow within 2 seconds.
			asked := 0
			for quiet := time.After(3 * time.Second); ; {
				select {
				case answer := <-p.answers:
					if answer["kind"] == "certificate" {
						asked++
					}
					continue
				case <-quiet:
				}
				break
			}
			if asked > 1 {
				t.Fatalf("a certificate was asked for %d times more", asked)
			}
		})
	}
}

func TestNoCertificateIsAskedForUnderANameThatNobodyConfirmed(t *testing.T) {
	t.Parallel()
	net, folder := openTailnet(t), privateFolder(t)
	p := signedIn(t, net, folder, net.settings())
	p.open(network, "other."+domain)
	p.wait(said{"kind": "shut", "why": otherName})
	if _, err := os.Stat(filepath.Join(folder, "issuer.pem")); !os.IsNotExist(err) {
		t.Fatal("a certificate was asked for")
	}
}

func TestACertificateIsAskedForAgainAndTheWaitCanBeEnded(t *testing.T) {
	t.Parallel()
	net := openTailnet(t)
	settings := net.settings()
	settings.Refusals = 3
	p := signedIn(t, net, privateFolder(t), settings)
	p.open(network, guestName)
	p.wait(said{"kind": "certificate", "failed": 0})
	p.wait(said{"kind": "certificate", "failed": 1})
	p.say(order{Kind: "shut"})
	p.wait(said{"kind": "shut", "why": asked})
	p.opened(network)
}

func TestAnOldProgramLetsNoStrangersIn(t *testing.T) {
	t.Parallel()
	net := openTailnet(t)
	settings := net.settings()
	settings.Built = time.Now().Add(-oldAfter + 8*time.Second).UnixMilli()
	p := signedIn(t, net, privateFolder(t), settings)
	p.opened(anyone)
	p.wait(said{"kind": "shut", "why": tooOld})
	p.open(anyone, guestName)
	p.wait(said{"kind": "shut", "why": tooOld})
	p.opened(network)
}

func TestADeviceStaysAndStartsClosed(t *testing.T) {
	t.Parallel()
	net, folder := openTailnet(t), privateFolder(t)
	p := signedIn(t, net, folder, net.settings())
	p.opened(anyone)
	key := net.device(t).Key

	second := launch(t, folder, net.settings())
	second.wait(said{"kind": "cannot", "why": takenFolder})
	second.end()

	visitor := newGuest(t, net, folder)
	p.input.Close()
	p.end()
	if conn, err := visitor.inside(443); err == nil {
		conn.Close()
		t.Fatal("somebody came in after the program ended")
	}

	p = launch(t, folder, net.settings())
	p.wait(said{"kind": "ready", "device": true, "moved": false})
	p.open(network, guestName)
	p.wait(said{"kind": "shut", "why": notReady})
	p.say(order{Kind: "resume"})
	p.wait(said{"kind": "state", "state": "running", "name": guestName})
	p.say(order{Kind: "look", N: 1})
	p.wait(said{"kind": "serves", "to": "", "exact": true})
	if net.device(t).Key != key {
		t.Fatal("it is another device now")
	}
}

func TestACopiedFolderIsSignedInAnew(t *testing.T) {
	t.Parallel()
	net, folder := openTailnet(t), privateFolder(t)
	p := signedIn(t, net, folder, net.settings())
	p.input.Close()
	p.end()

	copied := filepath.Join(t.TempDir(), "copied")
	if err := os.CopyFS(copied, os.DirFS(folder)); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(copied, 0o700); err != nil {
		t.Fatal(err)
	}
	second := launch(t, copied, net.settings())
	second.wait(said{"kind": "ready", "device": false, "moved": true})
	if _, err := os.Stat(filepath.Join(copied, deviceName)); !os.IsNotExist(err) {
		t.Fatal("the copied key is still there")
	}
	second.say(order{Kind: "resume"})
	second.wait(said{"kind": "state", "state": "signed-out"})

	p = launch(t, folder, net.settings())
	p.wait(said{"kind": "ready", "device": true})
	p.say(order{Kind: "resume"})
	p.wait(said{"kind": "state", "state": "running"})
}

func TestSigningOutTellsTailscaleAndForgetsTheKey(t *testing.T) {
	t.Parallel()
	net, folder := openTailnet(t), privateFolder(t)
	p := signedIn(t, net, folder, net.settings())
	p.opened(network)
	p.say(order{Kind: "sign-out"})
	p.wait(said{"kind": "signed-out", "told": true})
	p.end()
	if net.signedOut.Load() != 1 {
		t.Fatal("Tailscale was not told")
	}
	if _, err := os.Stat(filepath.Join(folder, deviceName)); !os.IsNotExist(err) {
		t.Fatal("the key is still there")
	}
}

func TestAKeyIsForgottenAlsoWhenTailscaleCannotBeTold(t *testing.T) {
	t.Parallel()
	net, folder := openTailnet(t), privateFolder(t)
	p := signedIn(t, net, folder, net.settings())
	net.down.Store(true)
	p.say(order{Kind: "sign-out"})
	p.wait(said{"kind": "signed-out", "told": false})
	p.end()
	if _, err := os.Stat(filepath.Join(folder, deviceName)); !os.IsNotExist(err) {
		t.Fatal("the key is still there")
	}
}

func TestADeviceWaitsForItsApproval(t *testing.T) {
	t.Parallel()
	net := openTailnet(t)
	net.RequireMachineAuth = true
	p := signedIn(t, net, privateFolder(t), net.settings())
	p.wait(said{"kind": "state", "state": "approval", "link": machinesPage})
	key := net.device(t).Key
	if !net.CompleteDeviceApproval(net.HTTPTestServer.URL, net.HTTPTestServer.URL+"/admin", &key) {
		t.Fatal("not approved")
	}
	p.wait(said{"kind": "state", "state": "running"})
}

func TestALostSignInIsNotRenewedByItself(t *testing.T) {
	t.Parallel()
	net, folder := openTailnet(t), privateFolder(t)
	p := signedIn(t, net, folder, net.settings())
	net.change(t, func(node *tailcfg.Node) { node.KeyExpiry = time.Now().Add(-time.Minute) })
	if answer := p.wait(said{"kind": "state", "state": "signed-out"}); answer["link"] != nil {
		t.Fatalf("nobody asked for %v", answer["link"])
	}
	p.say(order{Kind: "sign-in"})
	link := ""
	for link == "" {
		link, _ = p.wait(said{"kind": "state", "state": "sign-in"})["link"].(string)
	}
	for _, node := range net.AllNodes() {
		node.KeyExpiry = time.Time{}
		net.UpdateNode(node)
	}
	if !net.CompleteAuth(link) {
		t.Fatalf("%q is no sign-in link", link)
	}
	p.wait(said{"kind": "state", "state": "running"})
}

func TestTheCageRefusesWhatTheProgramNeverNeeds(t *testing.T) {
	t.Parallel()
	net := openTailnet(t)
	home, err := os.MkdirTemp("", "home")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(home)
	if err := os.WriteFile(filepath.Join(home, "secret"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	p := launch(t, privateFolder(t), net.settings())
	p.wait(said{"kind": "ready"})
	p.say(order{Kind: "prove", Home: home})
	proof := p.wait(said{"kind": "proof"})["proof"].(map[string]any)
	want := map[string]string{
		"read": "EACCES", "list": "EACCES", "write": "EACCES", "run": "EPERM", "connect": "EPERM", "listen": "EACCES", "signal": "EPERM",
		"reach": "EACCES", "fast": "EPERM", "protocol": "EPERM",
	}
	for name, refused := range want {
		if proof[name] != refused {
			t.Errorf("%s: %v, not %s", name, proof[name], refused)
		}
	}
	if len(proof) != len(want) {
		t.Errorf("the proof has %v", proof)
	}
}

func TestBytesFlowOnlyAsFastAsTheOtherSideTakesThem(t *testing.T) {
	t.Parallel()
	net, folder := openTailnet(t), privateFolder(t)
	p := signedIn(t, net, folder, net.settings())
	p.opened(network)
	conn, err := newGuest(t, net, folder).inside(443)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	connection := number(p.wait(said{"kind": "connection"}), "connection")

	all := bytes.Repeat([]byte("kite "), 100_000)
	go func() { _, _ = conn.Write(all) }()
	var got []byte
	idle := func(limit time.Duration) {
		for {
			select {
			case came := <-p.pieces:
				got = append(got, came.bytes...)
			case <-time.After(limit):
				return
			}
		}
	}
	idle(time.Second)
	if len(got) != window {
		t.Fatalf("%d bytes came unasked", len(got))
	}
	for told := 0; len(got) < len(all); {
		p.say(order{Kind: "sent", Connection: connection, Bytes: len(got) - told})
		told = len(got)
		came := <-p.pieces
		got = append(got, came.bytes...)
	}
	if !bytes.Equal(got, all) {
		t.Fatal("other bytes came")
	}

	back := make(chan []byte, 1)
	go func() {
		read, _ := io.ReadAll(conn)
		back <- read
	}()
	for rest, free := all, window; len(rest) > 0; {
		n := min(len(rest), maxPiece, free)
		if n > 0 {
			p.data(connection, rest[:n])
			rest, free = rest[n:], free-n
			continue
		}
		free += int(number(p.wait(said{"kind": "sent", "connection": connection}), "bytes"))
	}
	p.say(order{Kind: "close", Connection: connection})
	if !bytes.Equal(<-back, all) {
		t.Fatal("the visitor got other bytes")
	}
}

func TestWhoSaysNothingKeepsNobodyOut(t *testing.T) {
	t.Parallel()
	net, folder := openTailnet(t), privateFolder(t)
	p := signedIn(t, net, folder, net.settings())
	p.opened(anyone)
	enters := func(conn io.Closer, err error, who string) {
		t.Helper()
		if err != nil {
			t.Fatalf("%s was kept out: %v", who, err)
		}
		p.wait(said{"kind": "connection"})
		conn.Close()
	}
	visitor := newServersOfTailscale(t, net, folder)
	conn, err := visitor.outsideSoon("203.0.113.9:1", 443)
	enters(conn, err, "the first")
	quiet := func(from string) {
		t.Helper()
		conn, err := visitor.silent(from, 443)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { conn.Close() })
	}
	for range maxGreetingsOfOne {
		quiet("203.0.113.9:1")
	}
	conn, err = visitor.outside("203.0.113.9:1", 443)
	enters(conn, err, "one of the same address")
	for at := range maxGreetings {
		quiet(fmt.Sprintf("[2001:db8:0:%x::1]:1", at%32))
	}
	for _, from := range []string{"203.0.113.9:1", "[2001:db8:0:1::2]:1", "[2001:db8:1::1]:1"} {
		conn, err = visitor.outside(from, 443)
		enters(conn, err, from)
	}
	p.say(order{Kind: "visit", N: 1, Ask: []byte("who is there")})
	p.serve("the server")
	p.wait(said{"kind": "visited", "n": 1, "got": "dGhlIHNlcnZlcg=="})
}

func TestABetterPageForFunnelHoldsUpNothing(t *testing.T) {
	t.Parallel()
	net := newTailnet(t, nodecap.HTTPS)
	page := net.HTTPTestServer.URL + "/f/funnel"
	asked, answer := make(chan struct{}, 10), make(chan struct{})
	help := func() string {
		asked <- struct{}{}
		select {
		case <-answer:
		case <-t.Context().Done():
		}
		return `{"url":"` + page + `"}`
	}
	net.help.Store(&help)
	p := signedIn(t, net, privateFolder(t), net.settings())
	first := p.open(anyone, guestName)
	p.wait(said{"kind": "shut", "n": first, "why": needsFunnel, "link": rulesPage})
	<-asked
	p.opened(network)
	answer <- struct{}{}
	p.say(order{Kind: "shut"})
	p.wait(said{"kind": "shut", "n": p.opens, "why": "asked"})
	second := p.open(anyone, guestName)
	<-asked
	answer <- struct{}{}
	for {
		if said := <-p.answers; said["kind"] == "page" {
			if number(said, "n") != second || said["link"] != page {
				t.Fatalf("it said %v", said)
			}
			return
		}
	}
}

func TestTheProgramEndsWhenTheServerStopsReading(t *testing.T) {
	t.Parallel()
	net := openTailnet(t)
	settings := net.settings()
	settings.Unread = 1000
	p := signedIn(t, net, privateFolder(t), settings)
	p.opened(network)
	p.deaf.Lock()
	t.Cleanup(p.deaf.Unlock)
	go func() {
		for n := range uint32(10_000) {
			p.say(order{Kind: "ping", N: n})
		}
	}()
	for end := time.Now().Add(patience); p.isThere(); time.Sleep(50 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("the program goes on")
		}
	}
}

func TestTheProgramEndsWhenTheServerSaysNothingWhileItIsOpen(t *testing.T) {
	t.Parallel()
	net := openTailnet(t)
	settings := net.settings()
	settings.Silence = 2000
	p := signedIn(t, net, privateFolder(t), settings)
	time.Sleep(3 * time.Second)
	p.opened(network)
	for n := range uint32(6) {
		time.Sleep(500 * time.Millisecond)
		p.say(order{Kind: "ping", N: n + 1})
	}
	p.wait(said{"kind": "pong", "n": 6})
	p.wait(said{"kind": "cannot", "why": stuck})
	p.end()
}

func TestNothingStaysServedWhenOpeningFailsHalfway(t *testing.T) {
	t.Parallel()
	net := openTailnet(t)
	p, w := inThisProcess(t, net)
	p.signIn(net)
	taken := make(chan error)
	w.done <- func() {
		_, err := w.server.Listen("tcp", ":443")
		taken <- err
	}
	if err := <-taken; err != nil {
		t.Fatal(err)
	}
	p.open(anyone, guestName)
	p.wait(said{"kind": "shut", "why": notOpened})
	p.say(order{Kind: "look", N: 1})
	p.wait(said{"kind": "serves", "to": "", "exact": true})
}

func TestTheProgramEndsAtTheFirstWrongMessage(t *testing.T) {
	t.Parallel()
	net := openTailnet(t)
	for name, wrong := range map[string]func(*running){
		"an address": func(p *running) {
			p.frame(controlFrame, []byte(`{"kind":"visit","n":1,"ask":"eA==","address":"192.0.2.1:22"}`))
		},
		"an unknown word":      func(p *running) { p.say(order{Kind: "connect"}) },
		"no JSON":              func(p *running) { p.frame(controlFrame, []byte("kite")) },
		"an unknown frame":     func(p *running) { p.frame(9, []byte("kite")) },
		"a frame too long":     func(p *running) { p.frame(dataFrame, make([]byte, maxPiece+5)) },
		"a message too long":   func(p *running) { p.frame(controlFrame, bytes.Repeat([]byte(" "), maxOrder+1)) },
		"an unknown visitor":   func(p *running) { p.data(5, []byte("kite")) },
		"a visitor never sent": func(p *running) { p.say(order{Kind: "sent", Connection: 5, Bytes: 1}) },
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			p := launch(t, privateFolder(t), net.settings())
			p.wait(said{"kind": "ready"})
			wrong(p)
			p.wait(said{"kind": "cannot", "why": brokenRule})
			p.end()
		})
	}
}

func TestTheTestProgramNeedsAControlServerOfThisComputer(t *testing.T) {
	t.Parallel()
	for _, control := range []string{"", "https://controlplane.tailscale.com", "http://192.0.2.1:80", "http://127.0.0.1.kite.test"} {
		p := launch(t, privateFolder(t), testSettings{Control: control})
		if err := <-p.ended; err == nil || !strings.Contains(err.Error(), "exit status 2") {
			t.Errorf("%q: %v", control, err)
		}
	}
}

func TestAVisitorTakesLittleMemoryAndNoneAfterItsFarewell(t *testing.T) {
	t.Parallel()
	net := openTailnet(t)
	p, w := inThisProcess(t, net)
	p.signIn(net)
	p.opened(anyone)
	visitor := newServersOfTailscale(t, net, w.edition.folder)
	conn, err := visitor.outsideSoon("203.0.113.9:1", 443)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	connection := number(p.wait(said{"kind": "connection"}), "connection")
	held := w.visitors.find(connection)
	endpoint := endpointOf(held.conn)
	if endpoint == nil {
		t.Fatal("Tailscale's end of the connection was not found")
	}
	for way, size := range map[string]int64{
		"received": endpoint.SocketOptions().GetReceiveBufferSize(),
		"to send":  endpoint.SocketOptions().GetSendBufferSize(),
	} {
		if size > buffer {
			t.Errorf("%d bytes %s may wait", size, way)
		}
	}

	for free := window; ; {
		for ; free > 0; free -= maxPiece {
			p.data(connection, make([]byte, maxPiece))
		}
		stuck := time.After(2 * time.Second)
		select {
		case answer := <-p.answers:
			if answer["kind"] == "sent" {
				free += int(number(answer, "bytes"))
			}
			continue
		case <-stuck:
		}
		break
	}
	p.say(order{Kind: "close", Connection: connection})
	time.Sleep(time.Second)
	if state := tcp.EndpointState(endpoint.State()); state == tcp.StateError {
		t.Fatal("it had no time for its farewell")
	}
	for end := time.Now().Add(farewellTime + patience); tcp.EndpointState(endpoint.State()) != tcp.StateError; {
		if time.Now().After(end) {
			t.Fatalf("it is still there: %v", tcp.EndpointState(endpoint.State()))
		}
		time.Sleep(100 * time.Millisecond)
	}
	w.visitors.mu.Lock()
	defer w.visitors.mu.Unlock()
	if len(w.visitors.leaving) != 0 {
		t.Error("it still has a place")
	}
}

func TestWhoIsLeavingMakesRoomForTheNext(t *testing.T) {
	t.Parallel()
	net := openTailnet(t)
	p, w := inThisProcess(t, net)
	p.signIn(net)
	p.opened(anyone)
	var conns []*closing
	w.visitors.mu.Lock()
	for range maxVisitors {
		conn := newClosing()
		conns = append(conns, conn)
		w.visitors.leaving = append(w.visitors.leaving, &visitor{conn: conn})
	}
	w.visitors.mu.Unlock()
	visitor := newServersOfTailscale(t, net, w.edition.folder)
	conn, err := visitor.outsideSoon("203.0.113.9:1", 443)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	p.wait(said{"kind": "connection"})
	conns[0].wait(t)
	w.visitors.mu.Lock()
	left := len(w.visitors.leaving)
	w.visitors.mu.Unlock()
	select {
	case <-conns[1].closed:
		t.Error("more than the oldest had to go")
	default:
	}
	if left != maxVisitors-1 {
		t.Errorf("%d are leaving", left)
	}
}

func TestPublicGuestsLeaveRoomForWebhooks(t *testing.T) {
	t.Parallel()
	net := newTailnet(t, nodecap.HTTPS, nodecap.Funnel, nodecap.FunnelPorts+"?ports=8443,10000")
	p := signedIn(t, net, privateFolder(t), net.settings())
	if port := p.opened(anyone); port != 10000 {
		t.Fatalf("guest port %d", port)
	}
	p.say(order{Kind: "open", Hooks: true, N: 1, To: anyone, Name: guestName})
	p.wait(said{"kind": "opened", "hooks": true, "port": 8443})
	p.say(order{Kind: "look", N: 2})
	p.wait(said{"kind": "serves", "port": 10000, "exact": true})
}

func TestGuestFallbackKeepsItsPort(t *testing.T) {
	w := &way{}
	w.hooks = service{way: w, hooksOnly: true}
	w.guests.opening = &gate{port: 8443}
	if w.hooks.port(network) != 0 {
		t.Fatal("a webhook took the port of a guest link")
	}
	w.guests.gate, w.guests.opening = w.guests.opening, nil
	if w.hooks.port(network) != 0 {
		t.Fatal("a webhook took the port of a guest link")
	}
	w.guests.gate = nil
	if w.hooks.port(network) != 8443 {
		t.Fatal("the webhook port did not become available")
	}
}

func TestTwoPortsOnOneDevice(t *testing.T) {
	t.Parallel()
	net, folder := openTailnet(t), privateFolder(t)
	p := signedIn(t, net, folder, net.settings())
	p.opened(anyone)
	visitor := newServersOfTailscale(t, net, folder)
	openHooks := func(to audience) {
		p.say(order{Kind: "open", Hooks: true, N: 1, To: to, Name: guestName})
		p.wait(said{"kind": "opened", "hooks": true, "port": 8443, "to": to})
	}
	check := func(hooks bool, port int, to audience) {
		p.say(order{Kind: "look", Hooks: hooks, N: 2})
		p.wait(said{"kind": "serves", "n": 2, "port": port, "to": to, "exact": true})
	}
	visit := func(port uint16, hooks bool) {
		t.Helper()
		done := make(chan string, 1)
		go func() {
			conn, err := visitor.outsideSoon("203.0.113.9:1234", port)
			done <- talk(t, conn, err, "question")
		}()
		connection, got := p.serve("answer")
		if (connection["hooks"] == true) != hooks || got != "question" || <-done != "answer" {
			t.Fatalf("wrong port %v", connection)
		}
	}
	openHooks(network)
	check(false, 443, anyone)
	check(true, 8443, network)
	if conn, err := visitor.outside("203.0.113.9:1234", 8443); err == nil {
		conn.Close()
		t.Fatal("public webhook")
	}
	openHooks(anyone)
	check(true, 8443, anyone)
	check(false, 443, anyone)
	visit(8443, true)
	visit(443, false)
	p.say(order{Kind: "shut"})
	p.wait(said{"kind": "shut", "why": asked})
	check(false, 0, nobody)
	check(true, 8443, anyone)
	visit(8443, true)
	p.opened(anyone)
	p.say(order{Kind: "shut", Hooks: true})
	p.wait(said{"kind": "shut", "hooks": true, "why": asked})
	check(true, 0, nobody)
	check(false, 443, anyone)
	visit(443, false)
}
