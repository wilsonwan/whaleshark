//go:build waytest

package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"io"
	"io/fs"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"golang.org/x/sys/unix"
	"tailscale.com/client/local"
	"tailscale.com/ipn"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
	"tailscale.com/tailcfg/nodecap"
)

func TestOnlyLinksToTheSignInPagesAreShown(t *testing.T) {
	good := "https://login.tailscale.com/a/0123456789ab"
	if cleanLink(good) != good {
		t.Error("a sign-in link is not shown")
	}
	for _, bad := range []string{
		"", "http://login.tailscale.com/a/1", "https://login.tailscale.com.kite.test/a/1", "https://kite.test/login.tailscale.com",
		"https://login.tailscale.com:8443/a/1", "https://kite@login.tailscale.com/a/1", "https://login.tailscale.com@kite.test/a/1",
		"javascript:alert(1)", "https:login.tailscale.com", good + " or call us", good + "\n", good + "\u202e", good + "<b>",
		good + strings.Repeat("a", maxLink), "//login.tailscale.com/a/1",
	} {
		if link := cleanLink(bad); link != "" {
			t.Errorf("%q is shown as %q", bad, link)
		}
	}
}

func TestOnlyWholeHostNamesArePlain(t *testing.T) {
	for _, good := range []string{guestName, "a.b.c", "whaleshark-guests-1.tail1234.ts.net"} {
		if !plainName(good) {
			t.Errorf("%q is refused", good)
		}
	}
	for _, bad := range []string{
		"", "guests", "ts.net", "Guests.kite.ts.net", "a..b.c", ".a.b.c", "a.b.c.", "-a.b.c", "a-.b.c", "a b.c.d", "a/b.c.d",
		"a.b.c:443", strings.Repeat("a", 64) + ".b.c", strings.Repeat("a.", 130) + "b",
	} {
		if plainName(bad) {
			t.Errorf("%q is accepted", bad)
		}
	}
}

func TestTheStateIsSaidInWordsOfTheProgram(t *testing.T) {
	until := time.UnixMilli(1_800_000_000_000)
	self := func() *ipnstate.PeerStatus {
		return &ipnstate.PeerStatus{
			DNSName: "Whaleshark-Guests.kite.ts.net.", Online: true, KeyExpiry: &until,
			CapMap: tailcfg.NodeCapMap{nodecap.HTTPS: nil, nodecap.Funnel: nil},
		}
	}
	page := "https://login.tailscale.com/a/1"
	for name, each := range map[string]struct {
		status    ipnstate.Status
		signingIn bool
		want      stateAnswer
	}{
		"signed out":        {ipnstate.Status{BackendState: "NeedsLogin", AuthURL: page}, false, stateAnswer{State: "signed-out"}},
		"signing in":        {ipnstate.Status{BackendState: "NeedsLogin", AuthURL: page}, true, stateAnswer{State: "sign-in", Link: page}},
		"a strange link":    {ipnstate.Status{BackendState: "NeedsLogin", AuthURL: "https://kite.test"}, true, stateAnswer{State: "sign-in"}},
		"approval":          {ipnstate.Status{BackendState: "NeedsMachineAuth"}, false, stateAnswer{State: "approval", Link: machinesPage}},
		"something new":     {ipnstate.Status{BackendState: "Kite"}, false, stateAnswer{State: "starting"}},
		"nothing of it":     {ipnstate.Status{BackendState: "Running"}, false, stateAnswer{State: "starting"}},
		"running":           {ipnstate.Status{BackendState: "Running", Self: self(), CertDomains: []string{guestName}}, false, stateAnswer{State: "running", Name: guestName, Online: true, HTTPS: true, Funnel: true, Until: until.UnixMilli()}},
		"no certificates":   {ipnstate.Status{BackendState: "Running", Self: self()}, false, stateAnswer{State: "running", Name: guestName, Online: true, Funnel: true, Until: until.UnixMilli()}},
		"no name of a host": {ipnstate.Status{BackendState: "Running", Self: &ipnstate.PeerStatus{DNSName: "<b>.kite.ts.net."}}, false, stateAnswer{State: "starting"}},
	} {
		if got := describe(&each.status, each.signingIn); got != each.want {
			t.Errorf("%s: %+v", name, got)
		}
	}
}

func TestExactlyOneThingMayBeServed(t *testing.T) {
	at := func(names ...ipn.HostPort) *ipn.ServeConfig {
		config := &ipn.ServeConfig{AllowFunnel: map[ipn.HostPort]bool{}}
		for _, name := range names {
			config.AllowFunnel[name] = true
		}
		return config
	}
	inside := &gate{to: network, name: guestName, port: 443}
	outside := &gate{to: anyone, name: guestName, port: 443}
	for name, each := range map[string]struct {
		config *ipn.ServeConfig
		gate   *gate
		want   bool
	}{
		"nothing, shut":               {at(), nil, true},
		"nothing known, shut":         {nil, nil, true},
		"nothing, network":            {at(), inside, true},
		"nothing, anyone":             {at(), outside, false},
		"nothing known, anyone":       {nil, outside, false},
		"funnel, anyone":              {at(guestName + ":443"), outside, true},
		"funnel, network":             {at(guestName + ":443"), inside, false},
		"funnel, shut":                {at(guestName + ":443"), nil, false},
		"another port":                {at(guestName + ":8443"), outside, false},
		"another name":                {at("other.kite.ts.net:443"), outside, false},
		"one port too many":           {at(guestName+":443", guestName+":8443"), outside, false},
		"a port that is passed on":    {&ipn.ServeConfig{TCP: map[uint16]*ipn.TCPPortHandler{22: {}}}, inside, false},
		"a web page":                  {&ipn.ServeConfig{Web: map[ipn.HostPort]*ipn.WebServerConfig{"a:1": {}}}, nil, false},
		"a session in the foreground": {&ipn.ServeConfig{Foreground: map[string]*ipn.ServeConfig{"a": {}}}, nil, false},
	} {
		if exact(each.config, each.gate) != each.want {
			t.Errorf("%s: not %v", name, each.want)
		}
	}
}

func TestAHouseholdCountsAsOneAddress(t *testing.T) {
	groups := func(text string) [2]netip.Prefix {
		one, wide := groupsOf(netip.MustParseAddr(text))
		return [2]netip.Prefix{one, wide}
	}
	for _, each := range []struct {
		first, second  string
		isOne, areNear bool
	}{
		{"192.0.2.1", "192.0.2.2", false, false},
		{"2001:db8::1", "2001:db8::ffff:1", true, true},
		{"2001:db8::1%eth0", "2001:db8::1", true, true},
		{"2001:db8::1", "2001:db8:0:1::1", false, true},
		{"2001:db8::1", "2001:db8:1::1", false, false},
		{"fd7a:115c:a1e0::1", "fd7a:115c:a1e0::2", false, false},
	} {
		first, second := groups(each.first), groups(each.second)
		if first[0] == second[0] != each.isOne || first[1] == second[1] != each.areNear {
			t.Errorf("%s and %s: %v and %v", each.first, each.second, first, second)
		}
	}
}

// closing is a connection that tells when it was closed.
type closing struct {
	net.Conn
	closed chan struct{}
}

func newClosing() *closing { return &closing{closed: make(chan struct{}, 1)} }

func (c *closing) Close() error {
	c.closed <- struct{}{}
	return nil
}

func (c *closing) wait(t *testing.T) {
	t.Helper()
	select {
	case <-c.closed:
	case <-time.After(patience):
		t.Fatal("a connection was not closed")
	}
}

func TestTheOldestHandshakeGivesUpItsPlace(t *testing.T) {
	for name, each := range map[string]struct {
		most int
		from func(at int) netip.Addr
	}{
		"of one address": {maxGreetingsOfOne, func(int) netip.Addr { return netip.MustParseAddr("192.0.2.1") }},
		"of a /48": {maxGreetingsOfWide, func(at int) netip.Addr {
			return netip.AddrFrom16([16]byte{0x20, 1, 0xd, 0xb8, 7: byte(at)})
		}},
		"of everybody": {maxGreetings, func(at int) netip.Addr { return netip.AddrFrom4([4]byte{192, 0, byte(at >> 8), byte(at)}) }},
	} {
		v := newVisitors(nil, nil)
		bystander, _ := v.greet(newClosing(), netip.MustParseAddr("198.51.100.1"), false)
		if each.most == maxGreetings {
			v.greeted(bystander)
		}
		var conns []*closing
		var places []*greeting
		for at := range each.most + 1 {
			conn := newClosing()
			place, ok := v.greet(conn, each.from(at), false)
			if !ok {
				t.Fatalf("%s: number %d found no place", name, at)
			}
			conns, places = append(conns, conn), append(places, place)
		}
		conns[0].wait(t)
		if v.greeted(places[0]) {
			t.Errorf("%s: the oldest kept its place", name)
		}
		if _, ok := v.greet(newClosing(), netip.MustParseAddr("100.64.0.1"), true); !ok {
			t.Errorf("%s: the program itself found no place", name)
		}
		for at, place := range places[1:] {
			if !v.greeted(place) {
				t.Errorf("%s: number %d lost its place", name, at+1)
			}
		}
		if each.most != maxGreetings && !v.greeted(bystander) {
			t.Errorf("%s: somebody else lost a place", name)
		}
		if len(v.greetings) != 0 {
			t.Errorf("%s: %d places were not given back", name, len(v.greetings))
		}
	}
}

func TestMoreVisitorsThanTheServerTakesAreNotGreeted(t *testing.T) {
	v := newVisitors(nil, nil)
	for at := range uint32(maxVisitors) {
		v.all[at] = nil
	}
	if _, ok := v.greet(newClosing(), netip.MustParseAddr("192.0.2.1"), false); ok {
		t.Error("one more was greeted")
	}
	if _, ok := v.greet(newClosing(), netip.MustParseAddr("100.64.0.1"), true); !ok {
		t.Error("the program itself found no place")
	}
}

// late is a connection on which bytes come at the very moment at which it ends.
type late struct {
	*closing
	before func()
}

func (l late) Read(into []byte) (int, error) {
	l.before()
	return copy(into, "too late"), nil
}

func TestNothingFollowsTheEndOfAConnection(t *testing.T) {
	for name, end := range map[string]func(*visitors, *visitor){
		"that the visitor ended": func(v *visitors, each *visitor) { v.part(each) },
		"that the server ended":  func(v *visitors, each *visitor) { v.close(each.number) },
	} {
		var said bytes.Buffer
		v := newVisitors(&speaker{to: &said, unread: time.Minute}, nil)
		each := &visitor{number: 1, credit: window}
		each.changed = sync.NewCond(&each.mu)
		each.conn = late{newClosing(), func() { end(v, each) }}
		v.all[1], v.last = each, 1
		v.read(each)
		if strings.Contains(said.String(), "too late") {
			t.Errorf("bytes of a connection came after the word %s", name)
		}
	}
}

// slow is a listener that takes long to close.
type slow struct {
	net.Listener
	closing func()
}

func (s slow) Close() error {
	s.closing()
	return nil
}

func TestVisitorsAreGoneBeforeTailscaleAnswers(t *testing.T) {
	said := &bytes.Buffer{}
	v := newVisitors(&speaker{to: said, unread: time.Minute}, nil)
	conn := newClosing()
	each := &visitor{number: 1, conn: conn}
	each.changed = sync.NewCond(&each.mu)
	v.all[1], v.last = each, 1
	var ended why
	unreachable := func(context.Context, string, string) (net.Conn, error) { return nil, errors.New("not there") }
	w := &way{
		visitors: v, end: func(reason why) { ended = reason },
		tailscale: &local.Client{OmitAuth: true, Dial: unreachable},
	}
	w.guests.way, w.hooks.way = w, w
	w.guests.gate = &gate{listener: slow{closing: func() {
		if len(v.all) != 0 || !strings.Contains(said.String(), `"close"`) {
			t.Error("a visitor is still there")
		}
	}}}
	w.close()
	conn.wait(t)
	if ended != stuck {
		t.Errorf("a gate that cannot be closed ended the program with %q", ended)
	}
}

func TestOnlyAProgramOfKnownAgeLetsStrangersIn(t *testing.T) {
	now := time.UnixMilli(1_800_000_000_000)
	for built, want := range map[time.Time]bool{
		now: false, now.Add(-oldAfter): false, now.Add(-oldAfter - time.Second): true, now.Add(time.Second): true,
	} {
		if isOld(built, now) != want {
			t.Errorf("built %v before: not %v", now.Sub(built), want)
		}
	}
}

func TestAFilterThatDoesNotHoldEverywhereIsAFailure(t *testing.T) {
	if filtered(0, 0) != nil || filtered(4711, 0) == nil || !errors.Is(filtered(0, unix.EINVAL), unix.EINVAL) {
		t.Error("the answer of the kernel was read wrongly")
	}
}

func frameOf(kind byte, body string) []byte {
	return append(binary.BigEndian.AppendUint32(nil, uint32(1+len(body))), append([]byte{kind}, body...)...)
}

func TestOnlyWholeOrdersOfTheListAreRead(t *testing.T) {
	read := func(kind byte, body string) error {
		_, _, _, err := (&frames{from: bytes.NewReader(frameOf(kind, body))}).next()
		return err
	}
	for _, good := range []string{
		`{"kind":"resume"}`, `{"kind":"sign-in"}`, `{"kind":"sign-out"}`, `{"kind":"shut"}`, `{"kind":"prove","home":"/kite"}`,
		`{"kind":"open","n":1,"to":"network","name":"a.b.c"}`, `{"kind":"open","n":1,"to":"anyone","name":"a.b.c"}`, `{"kind":"look","n":1}`,
		`{"kind":"ping","n":0}`, `{"kind":"visit","n":1,"ask":"eA=="}`, `{"kind":"close","connection":1}`,
		`{"kind":"sent","connection":1,"bytes":131072}`,
	} {
		if err := read(controlFrame, good); err != nil {
			t.Errorf("%s: %v", good, err)
		}
	}
	for _, bad := range []string{
		`{}`, `[]`, `null`, ` `, `{"kind":"resume"}{}`, `{"kind":"resume","name":"a.b.c"}`, `{"kind":"resume","port":1}`,
		`{"kind":"open","n":1,"to":"network"}`, `{"kind":"open","n":1,"to":"here","name":"a.b.c"}`, `{"kind":"open","n":1,"to":"network","name":"a.b.c:22"}`,
		`{"kind":"open","to":"network","name":"a.b.c"}`,
		`{"kind":"prove","home":"kite"}`, `{"kind":"visit","n":1}`, `{"kind":"close"}`, `{"kind":"close","connection":-1}`,
		`{"kind":"sent","connection":1}`, `{"kind":"sent","connection":1,"bytes":131073}`, `{"kind":"sent","connection":1,"bytes":-1}`,
		`{"kind":"close","connection":1,"bytes":1}`,
	} {
		if err := read(controlFrame, bad); !errors.Is(err, errBroken) {
			t.Errorf("%s: %v", bad, err)
		}
	}
	for _, bad := range []string{"", "\x00\x00\x00\x01", "\x00\x00\x00\x00kite"} {
		if err := read(dataFrame, bad); !errors.Is(err, errBroken) {
			t.Errorf("%q: %v", bad, err)
		}
	}
	if _, _, _, err := (&frames{from: strings.NewReader("\x00\x00\x00\x09\x01{")}).next(); !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Errorf("half a frame: %v", err)
	}
}

func TestOnlyAPrivateFolderOfThisUserIsTaken(t *testing.T) {
	open := func(t *testing.T, path string) error {
		_, err := openFolder(path, "kite")
		return err
	}
	readable, file, link := privateFolder(t), filepath.Join(t.TempDir(), "file"), filepath.Join(t.TempDir(), "link")
	if err := os.Chmod(readable, 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := open(t, readable); !errors.Is(err, errFolder) {
		t.Errorf("others may read it: %v", err)
	}
	if err := open(t, file); !errors.Is(err, errFolder) {
		t.Errorf("a file: %v", err)
	}
	if err := open(t, "guest-way"); !errors.Is(err, errFolder) {
		t.Errorf("no whole path: %v", err)
	}
	if err := open(t, filepath.Join(t.TempDir(), "nothing")); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("nothing there: %v", err)
	}
	real := privateFolder(t)
	if err := os.Symlink(real, link); err != nil {
		t.Fatal(err)
	}
	taken, err := openFolder(link, "kite")
	if err != nil || taken.path != real {
		t.Fatalf("a link to a folder: %v", err)
	}
	if err := open(t, real); !errors.Is(err, errTaken) {
		t.Errorf("twice: %v", err)
	}
}

func TestAKeyIsKeptOnlyOnItsComputerAndInItsPlace(t *testing.T) {
	path := privateFolder(t)
	again := func(path, machine string) *folder {
		t.Helper()
		opened, err := openFolder(path, machine)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { unix.Close(opened.lock) })
		return opened
	}
	release := func(f *folder) { unix.Flock(f.lock, unix.LOCK_UN) }
	first := again(path, "kite")
	if first.known || first.moved {
		t.Fatal("an empty folder holds a device")
	}
	if err := first.begin(); err != nil {
		t.Fatal(err)
	}
	key := filepath.Join(first.device(), "key")
	if err := os.WriteFile(key, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	release(first)
	second := again(path, "kite")
	if !second.known || second.moved {
		t.Fatal("the device was not found again")
	}
	release(second)
	other := again(path, "another computer")
	if other.known || !other.moved {
		t.Fatal("the device of another computer was taken over")
	}
	if _, err := os.Stat(key); !errors.Is(err, fs.ErrNotExist) {
		t.Fatal("the key of another computer is still there")
	}
}
