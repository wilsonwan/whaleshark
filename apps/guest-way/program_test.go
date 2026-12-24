//go:build waytest

package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"tailscale.com/net/netns"
	"tailscale.com/tailcfg"
	"tailscale.com/tailcfg/nodecap"
	"tailscale.com/tsnet"
	"tailscale.com/tstest/integration"
	"tailscale.com/tstest/integration/testcontrol"
	"tailscale.com/types/key"
)

const (
	domain    = "kite.ts.net"
	guestName = hostname + "." + domain
	patience  = 20 * time.Second
)

var wayProgram string

func TestMain(m *testing.M) {
	if conn, err := net.DialTimeout("tcp", "1.1.1.1:443", time.Second); err == nil {
		conn.Close()
		fmt.Println("These tests run only where the internet cannot be reached: pnpm way test")
		os.Exit(1)
	}
	wayProgram = os.Getenv("GUEST_WAY_PROGRAM")
	netns.SetEnabled(false)
	os.Exit(m.Run())
}

// tailnet is a network of the test server, with a relay, on this computer alone.
type tailnet struct {
	*testcontrol.Server
	ports        []uint16
	capabilities []nodecap.Cap
	// signedOut is how many devices said that they sign out.
	signedOut atomic.Int32
	// down makes it answer nothing but an error.
	down atomic.Bool
}

func portOf(t *testing.T, address string) uint16 {
	t.Helper()
	link, err := url.Parse(address)
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.ParseUint(link.Port(), 10, 16)
	if err != nil {
		t.Fatal(err)
	}
	return uint16(port)
}

func newTailnet(t *testing.T, capabilities ...nodecap.Cap) *tailnet {
	t.Helper()
	quiet := func(string, ...any) {}
	control := &testcontrol.Server{
		DERPMap:        integration.RunDERPAndSTUN(t, quiet, "127.0.0.1"),
		DNSConfig:      &tailcfg.DNSConfig{Proxied: true, CertDomains: []string{guestName}},
		MagicDNSDomain: domain, RequireAuth: true, Logf: quiet, DefaultNodeCapabilities: &tailcfg.NodeCapMap{},
	}
	net := &tailnet{Server: control, capabilities: capabilities}
	control.MaybeRejectRequest = net.overhear
	control.HTTPTestServer = httptest.NewServer(control)
	t.Cleanup(control.HTTPTestServer.CloseClientConnections)
	net.ports = append(net.ports, portOf(t, control.HTTPTestServer.URL))
	for _, region := range control.DERPMap.Regions {
		for _, node := range region.Nodes {
			net.ports = append(net.ports, uint16(node.DERPPort))
		}
	}
	return net
}

// overhear sees each request first. The test server knows nothing of features or of signing out.
func (n *tailnet) overhear(request *http.Request) (status int, retryAfter, message string) {
	if n.down.Load() {
		return http.StatusServiceUnavailable, "", ""
	}
	switch request.URL.Path {
	case "/machine/feature/query":
		return http.StatusNotFound, "", ""
	case "/machine/register":
		text, err := io.ReadAll(request.Body)
		request.Body = io.NopCloser(bytes.NewReader(text))
		var register tailcfg.RegisterRequest
		if err == nil && json.Unmarshal(text, &register) == nil && !register.Expiry.IsZero() && register.Expiry.Before(time.Now()) {
			n.signedOut.Add(1)
		}
	}
	return 0, "", ""
}

const allFunnelPorts = nodecap.FunnelPorts + "?ports=443,8443,10000"

func openTailnet(t *testing.T) *tailnet {
	return newTailnet(t, nodecap.HTTPS, nodecap.Funnel, allFunnelPorts)
}

func (n *tailnet) settings() testSettings {
	return testSettings{Control: n.HTTPTestServer.URL, Ports: n.ports, Built: time.Now().UnixMilli()}
}

func (n *tailnet) device(t *testing.T) *tailcfg.Node {
	t.Helper()
	for _, node := range n.AllNodes() {
		if strings.HasPrefix(node.Name, hostname) || strings.HasPrefix(node.Hostinfo.Hostname(), hostname) {
			return node
		}
	}
	t.Fatal("the control server has no device of the program")
	return nil
}

func (n *tailnet) change(t *testing.T, change func(*tailcfg.Node)) {
	t.Helper()
	node := n.device(t)
	change(node)
	n.UpdateNode(node)
}

func (n *tailnet) allow(t *testing.T, capabilities ...nodecap.Cap) {
	t.Helper()
	all := tailcfg.NodeCapMap{}
	for _, each := range capabilities {
		all[each] = nil
	}
	n.SetNodeCapMap(n.device(t).Key, all)
}

type said map[string]any

type running struct {
	t       *testing.T
	input   io.WriteCloser
	answers chan said
	pieces  chan piece
	ended   chan error
}

type piece struct {
	connection uint32
	bytes      []byte
}

func privateFolder(t *testing.T) string {
	t.Helper()
	folder := filepath.Join(t.TempDir(), "guest-way")
	if err := os.Mkdir(folder, 0o700); err != nil {
		t.Fatal(err)
	}
	return folder
}

func launch(t *testing.T, folder string, settings testSettings) *running {
	t.Helper()
	text, _ := json.Marshal(settings)
	return launchCommand(t, exec.Command(wayProgram, folder, string(text)))
}

func launchCommand(t *testing.T, command *exec.Cmd) *running {
	t.Helper()
	input, _ := command.StdinPipe()
	output, _ := command.StdoutPipe()
	var words bytes.Buffer
	command.Stderr = &words
	if err := command.Start(); err != nil {
		t.Fatal(err)
	}
	p := &running{t, input, make(chan said, 10000), make(chan piece, 10000), make(chan error, 1)}
	go func() {
		p.read(output)
		err := command.Wait()
		if words.Len() > 0 {
			err = fmt.Errorf("%v: %s", err, words.String())
		}
		p.ended <- err
		close(p.answers)
	}()
	t.Cleanup(func() {
		input.Close()
		time.AfterFunc(patience, func() { command.Process.Kill() })
		for range p.answers {
		}
	})
	return p
}

func (p *running) read(output io.Reader) {
	for {
		var head [4]byte
		if _, err := io.ReadFull(output, head[:]); err != nil {
			return
		}
		body := make([]byte, binary.BigEndian.Uint32(head[:]))
		if _, err := io.ReadFull(output, body); err != nil {
			return
		}
		if body[0] == dataFrame {
			p.pieces <- piece{binary.BigEndian.Uint32(body[1:]), body[5:]}
			continue
		}
		var answer said
		if err := json.Unmarshal(body[1:], &answer); err != nil {
			p.t.Errorf("not JSON: %q", body)
			return
		}
		p.answers <- answer
	}
}

func (p *running) frame(kind byte, body []byte) {
	frame := binary.BigEndian.AppendUint32(nil, uint32(1+len(body)))
	_, _ = p.input.Write(append(append(frame, kind), body...))
}

func (p *running) say(answer order) {
	text, _ := json.Marshal(answer)
	p.frame(controlFrame, text)
}

func (p *running) data(connection uint32, bytes []byte) {
	p.frame(dataFrame, append(binary.BigEndian.AppendUint32(nil, connection), bytes...))
}

func matches(answer, want said) bool {
	for name, value := range want {
		if fmt.Sprint(answer[name]) != fmt.Sprint(value) {
			return false
		}
	}
	return true
}

// wait returns the next answer that holds all of want. Those before it are dropped.
func (p *running) wait(want said) said {
	p.t.Helper()
	var others []said
	late := time.After(patience)
	for {
		select {
		case answer, open := <-p.answers:
			if !open {
				p.t.Fatalf("the program ended (%v) before %v. It said %v", <-p.ended, want, others)
			}
			if matches(answer, want) {
				return answer
			}
			others = append(others, answer)
		case <-late:
			p.t.Fatalf("no %v. It said %v", want, others)
		}
	}
}

func (p *running) end() {
	p.t.Helper()
	select {
	case <-p.ended:
	case <-time.After(patience):
		p.t.Fatal("the program did not end")
	}
}

// signedIn starts the program with a new device that a person signed in.
func signedIn(t *testing.T, net *tailnet, folder string, settings testSettings) *running {
	t.Helper()
	p := launch(t, folder, settings)
	p.wait(said{"kind": "ready", "device": false, "moved": false})
	p.say(order{Kind: "sign-in"})
	for {
		link, _ := p.wait(said{"kind": "state", "state": "sign-in"})["link"].(string)
		if link == "" {
			continue
		}
		if !net.CompleteAuth(link) {
			t.Fatalf("%q is no sign-in link", link)
		}
		if !net.RequireMachineAuth {
			p.wait(said{"kind": "state", "state": "running", "name": guestName})
			if len(net.capabilities) > 0 {
				net.allow(t, net.capabilities...)
				p.wait(said{"kind": "state", "https": true})
			}
		}
		return p
	}
}

func (p *running) opened(to audience) uint16 {
	p.t.Helper()
	p.say(order{Kind: "open", To: to, Name: guestName})
	return uint16(p.wait(said{"kind": "opened", "to": to, "name": guestName})["port"].(float64))
}

// guest is another device in the same network.
type guest struct {
	t      *testing.T
	server *tsnet.Server
	key    key.NodePublic
	roots  *x509.CertPool
}

func newGuest(t *testing.T, n *tailnet, folder string) *guest {
	t.Helper()
	quiet := func(string, ...any) {}
	server := &tsnet.Server{
		Dir: t.TempDir(), Hostname: "visitor", ControlURL: n.HTTPTestServer.URL, Logf: quiet,
		UserLogf: func(format string, words ...any) {
			text := fmt.Sprintf(format, words...)
			if at := strings.Index(text, "http"); at >= 0 {
				n.CompleteAuth(text[at:])
			}
		},
	}
	t.Cleanup(func() { server.Close() })
	ctx, cancel := context.WithTimeout(context.Background(), patience)
	defer cancel()
	status, err := server.Up(ctx)
	if err != nil {
		t.Fatal(err)
	}
	g := &guest{t: t, server: server, key: status.Self.PublicKey, roots: x509.NewCertPool()}
	if issuer, err := os.ReadFile(filepath.Join(folder, "issuer.pem")); err == nil {
		g.roots.AppendCertsFromPEM(issuer)
	}
	return g
}

func (g *guest) secured(conn net.Conn) (net.Conn, error) {
	secured := tls.Client(conn, &tls.Config{ServerName: guestName, RootCAs: g.roots})
	secured.SetDeadline(time.Now().Add(patience))
	if err := secured.Handshake(); err != nil {
		conn.Close()
		return nil, err
	}
	return secured, nil
}

// inside connects as somebody in the person's network does.
func (g *guest) inside(port uint16) (net.Conn, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	conn, err := g.server.Dial(ctx, "tcp", fmt.Sprintf("%s:%d", guestName, port))
	if err != nil {
		return nil, err
	}
	return g.secured(conn)
}

// newServersOfTailscale is a device that may bring visitors from the internet.
func newServersOfTailscale(t *testing.T, n *tailnet, folder string) *guest {
	t.Helper()
	g := newGuest(t, n, folder)
	n.SetUnsignedPeerAPIOnly(g.key, true)
	return g
}

// outside connects as the servers of Tailscale do for somebody on the internet.
func (g *guest) outside(from string, port uint16) (net.Conn, error) {
	g.t.Helper()
	tailscale, err := g.server.LocalClient()
	if err != nil {
		return nil, err
	}
	for end := time.Now().Add(patience); time.Now().Before(end); time.Sleep(100 * time.Millisecond) {
		status, err := tailscale.Status(context.Background())
		if err != nil {
			return nil, err
		}
		for _, peer := range status.Peer {
			if len(peer.PeerAPIURL) == 0 {
				continue
			}
			at := strings.TrimPrefix(peer.PeerAPIURL[0], "http://")
			conn, err := g.server.Dial(context.Background(), "tcp", at)
			if err != nil {
				return nil, err
			}
			request, _ := http.NewRequest("POST", "/v0/ingress", nil)
			request.Host = at
			request.Header.Set("Tailscale-Ingress-Src", from)
			request.Header.Set("Tailscale-Ingress-Target", fmt.Sprintf("%s:%d", guestName, port))
			if err := request.Write(conn); err != nil {
				return nil, err
			}
			answer := make([]byte, 0, 4096)
			for !bytes.HasSuffix(answer, []byte("\r\n\r\n")) && len(answer) < cap(answer) {
				conn.SetReadDeadline(time.Now().Add(patience))
				if _, err := io.ReadFull(conn, answer[len(answer):len(answer)+1]); err != nil {
					return nil, err
				}
				answer = answer[:len(answer)+1]
			}
			if !bytes.Contains(answer, []byte(" 101 ")) {
				conn.Close()
				return nil, fmt.Errorf("refused: %.40q", answer)
			}
			return g.secured(conn)
		}
	}
	return nil, fmt.Errorf("the device cannot be reached")
}

// outsideSoon tries until the device knows who the servers of Tailscale are.
func (g *guest) outsideSoon(from string, port uint16) (conn net.Conn, err error) {
	g.t.Helper()
	for end := time.Now().Add(patience); time.Now().Before(end); time.Sleep(100 * time.Millisecond) {
		if conn, err = g.outside(from, port); err == nil {
			return conn, nil
		}
	}
	return nil, err
}
