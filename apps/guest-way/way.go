package main

import (
	"context"
	"crypto/tls"
	"errors"
	"io"
	"io/fs"
	"net"
	"net/netip"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"tailscale.com/client/local"
	"tailscale.com/ipn"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg/nodecap"
	"tailscale.com/tsnet"
)

const (
	hostname = "whaleshark-guests"

	// oldAfter is when strangers are no longer let in, because repairs of Tailscale are missing.
	oldAfter = 90 * 24 * time.Hour

	lookEvery      = 5 * time.Second
	stepTime       = 30 * time.Second
	certificateAge = time.Hour
	longestPause   = time.Hour
	visitTime      = 10 * time.Second
)

// why is a fixed word for the server. No text of Tailscale is ever passed on.
type why string

const (
	asked       why = "asked"
	notReady    why = "not-ready"
	signedOut   why = "signed-out"
	otherName   why = "name"
	needsHTTPS  why = "https"
	needsFunnel why = "funnel"
	noPort      why = "port"
	tooOld      why = "old"
	otherServes why = "serves"
	notOpened   why = "failed"

	brokenRule   why = "rule"
	noFolder     why = "folder"
	takenFolder  why = "taken"
	noCage       why = "cage"
	noTailscale  why = "tailscale"
	stuck        why = "stuck"
	namesChanged why = "names"
)

// funnelPorts are the ports that Tailscale opens to the internet, the best one first.
var funnelPorts = []uint16{443, 10000, 8443}

// gate is the one port that the device serves while a choice of a person holds.
type gate struct {
	to       audience
	name     string
	port     uint16
	listener net.Listener
	shut     atomic.Bool
}

type way struct {
	edition  edition
	folder   *folder
	speaker  *speaker
	visitors *visitors
	orders   chan order
	// done brings what other goroutines found out to the one that decides.
	done chan func()
	end  func(why)

	server    *tsnet.Server
	tailscale *local.Client
	// signingIn says that a person asked for the link with which one signs in.
	signingIn bool
	emptied   bool
	state     stateAnswer
	// unnamed says that the device runs under a name that is none of a host.
	unnamed bool
	self    *ipnstate.PeerStatus
	own     []netip.Addr

	guests, hooks service
	// heard is when the server said something last, as time since the program began.
	heard atomic.Int64
}

type service struct {
	*way
	hooksOnly bool
	// opens is the number of the last "open".
	opens uint32
	// letting says that somebody may come in, or soon may.
	letting atomic.Bool

	gate *gate
	// opening is the gate that waits for its certificate, or nil.
	opening *gate
	// stop ends the work of opening a gate, or is nil.
	stop     context.CancelFunc
	visiting bool
}

func (w *way) run(input io.Reader) {
	w.guests = service{way: w}
	w.hooks = service{way: w, hooksOnly: true}
	ended := make(chan struct{})
	go w.listen(input, ended)
	go w.guard()
	tick := time.NewTicker(lookEvery)
	for {
		select {
		case said := <-w.orders:
			w.obey(said)
		case then := <-w.done:
			then()
		case <-tick.C:
			w.check()
		case <-ended:
			w.close()
			if w.server != nil {
				w.server.Close()
			}
			return
		}
	}
}

var began = time.Now()

// guard ends the program when the server says nothing any more while somebody may come in.
func (w *way) guard() {
	for range time.Tick(w.edition.silence / 10) {
		if (w.guests.letting.Load() || w.hooks.letting.Load()) && time.Since(began)-time.Duration(w.heard.Load()) > w.edition.silence {
			w.end(stuck)
		}
	}
}

// listen reads what the server says, and passes on what belongs to a connection by itself, so that
// a slow answer of Tailscale holds up no visitor.
func (w *way) listen(input io.Reader, ended chan<- struct{}) {
	frames := &frames{from: input}
	for {
		said, connection, piece, err := frames.next()
		w.heard.Store(int64(time.Since(began)))
		switch {
		case errors.Is(err, errBroken):
			w.end(brokenRule)
		case err != nil:
			time.AfterFunc(stepTime, func() { w.end(stuck) })
			close(ended)
			return
		case connection != 0:
			w.visitors.data(connection, piece)
		case said.Kind == "sent":
			w.visitors.sent(said.Connection, said.Bytes)
		case said.Kind == "close":
			w.visitors.close(said.Connection)
		default:
			w.orders <- said
		}
	}
}

func (w *way) obey(said order) {
	gate := &w.guests
	if said.Hooks {
		gate = &w.hooks
	}
	switch said.Kind {
	case "ping":
		w.speaker.say(pongAnswer{"pong", said.N})
	case "prove":
		w.speaker.say(proofAnswer{"proof", prove(said.Home)})
	case "resume":
		if w.folder.known {
			w.start()
		} else {
			w.tell(stateAnswer{State: "signed-out"})
		}
	case "sign-in":
		w.signingIn = true
		if w.server == nil {
			w.start()
		} else if w.state.State == "signed-out" {
			if err := w.within(w.tailscale.StartLoginInteractive); err != nil {
				w.end(noTailscale)
			}
			w.state = stateAnswer{}
		}
	case "sign-out":
		w.signOut()
	case "open":
		gate.opens = said.N
		gate.open(said.To, said.Name)
	case "shut":
		gate.close()
		gate.refuse(asked)
	case "look":
		gate.look(said.N)
	case "visit":
		gate.visit(said.N, said.Ask)
	}
}

// within does one step that the program cannot go on without, and ends it when that takes too long.
func (w *way) within(step func(context.Context) error) error {
	ctx, cancel := context.WithTimeout(context.Background(), stepTime)
	defer cancel()
	watch := time.AfterFunc(stepTime+time.Second, func() { w.end(stuck) })
	defer watch.Stop()
	return step(ctx)
}

func (w *way) start() {
	if w.server != nil {
		return
	}
	if err := w.folder.begin(); err != nil {
		w.end(noFolder)
	}
	quiet := func(string, ...any) {}
	w.server = &tsnet.Server{
		Dir: w.folder.device(), Hostname: hostname, ControlURL: w.edition.control, Logf: quiet, UserLogf: quiet,
	}
	err := w.within(func(context.Context) error { return w.server.Start() })
	if err == nil {
		err = limitBuffers(w.server)
	}
	if err == nil {
		w.tailscale, err = w.server.LocalClient()
	}
	if err != nil {
		w.end(noTailscale)
	}
	go w.watch(w.tailscale)
}

// watch looks at the device whenever Tailscale says that something changed, and every few seconds.
func (w *way) watch(tailscale *local.Client) {
	changed := make(chan struct{}, 1)
	go func() {
		for {
			watcher, err := tailscale.WatchIPNBus(context.Background(), ipn.NotifyInitialState|ipn.NotifyNoNetMap)
			for err == nil {
				if _, err = watcher.Next(); err == nil {
					select {
					case changed <- struct{}{}:
					default:
					}
				}
			}
			time.Sleep(lookEvery)
		}
	}()
	for {
		ctx, cancel := context.WithTimeout(context.Background(), stepTime)
		status, err := tailscale.StatusWithoutPeers(ctx)
		cancel()
		if err == nil {
			w.done <- func() { w.learn(status) }
		}
		select {
		case <-changed:
			time.Sleep(100 * time.Millisecond)
		case <-time.After(lookEvery):
		}
	}
}

// describe says in the program's own words how the device stands.
func describe(status *ipnstate.Status, signingIn bool) stateAnswer {
	switch status.BackendState {
	case ipn.NeedsLogin.String():
		if !signingIn {
			return stateAnswer{State: "signed-out"}
		}
		return stateAnswer{State: "sign-in", Link: cleanLink(status.AuthURL)}
	case ipn.NeedsMachineAuth.String():
		return stateAnswer{State: "approval", Link: machinesPage}
	case ipn.Running.String():
		if status.Self == nil {
			break
		}
		name := strings.ToLower(strings.TrimSuffix(status.Self.DNSName, "."))
		if !plainName(name) {
			break
		}
		state := stateAnswer{
			State: "running", Name: name, Online: status.Self.Online,
			HTTPS:  status.Self.HasCap(nodecap.HTTPS) && slices.Contains(status.CertDomains, name),
			Funnel: status.Self.HasCap(nodecap.Funnel),
		}
		if status.Self.KeyExpiry != nil {
			state.Until = status.Self.KeyExpiry.UnixMilli()
		}
		return state
	}
	return stateAnswer{State: "starting"}
}

func (w *way) learn(status *ipnstate.Status) {
	if w.server == nil {
		return
	}
	now := describe(status, w.signingIn)
	w.unnamed = status.BackendState == ipn.Running.String() && now.State != "running"
	if now.State == "running" {
		w.signingIn = false
		w.self, w.own = status.Self, status.TailscaleIPs
		if !w.emptied {
			if err := w.within(w.empty); err != nil {
				w.end(noTailscale)
			}
			w.emptied = true
		}
	}
	w.tell(now)
	w.check()
}

func (w *way) tell(now stateAnswer) {
	now.Kind = "state"
	if now != w.state {
		w.state = now
		w.speaker.say(now)
	}
}

// empty takes back whatever an earlier run let the device serve.
func (w *way) empty(ctx context.Context) error {
	return w.tailscale.SetServeConfig(ctx, &ipn.ServeConfig{})
}

// isOld says that repairs may be missing. A clock that shows a time before the program was built
// cannot tell, so that counts as old too.
func isOld(built, now time.Time) bool {
	age := now.Sub(built)
	return age < 0 || age > oldAfter
}

// obstacle is what stands against letting these people in under this name now, or "".
func (w *service) obstacle(to audience, name string) why {
	switch {
	case w.state.State == "signed-out", w.state.State == "approval", w.state.State == "sign-in":
		return signedOut
	case to == anyone && isOld(w.edition.built, time.Now()):
		return tooOld
	case w.unnamed:
		return otherName
	case w.state.State != "running":
		return ""
	case w.state.Name != name:
		return otherName
	case !w.state.HTTPS:
		return needsHTTPS
	case to == anyone && !w.state.Funnel:
		return needsFunnel
	case w.port(to) == 0:
		return noPort
	}
	return ""
}

func (w *service) port(to audience) uint16 {
	if w.hooksOnly {
		if w.guests.uses(8443) || to == anyone && ipn.CheckFunnelPort(8443, w.self) != nil {
			return 0
		}
		return 8443
	}
	if to == network {
		return funnelPorts[0]
	}
	for _, port := range funnelPorts {
		if !w.hooks.uses(port) && ipn.CheckFunnelPort(port, w.self) == nil {
			return port
		}
	}
	return 0
}

func (w *service) uses(port uint16) bool {
	return w.gate != nil && w.gate.port == port || w.opening != nil && w.opening.port == port
}

func (w *way) close() {
	w.guests.close()
	w.hooks.close()
}

// check closes the gate, or ends its opening, when something changed that a person did not agree to.
func (w *way) check() {
	if file, err := os.Open(nameFiles[0]); err == nil {
		file.Close()
	} else if errors.Is(err, fs.ErrPermission) {
		w.end(namesChanged)
	}
	w.guests.checkGate()
	w.hooks.checkGate()
}

func (w *service) checkGate() {
	agreed := w.gate
	if agreed == nil {
		agreed = w.opening
	}
	if agreed == nil {
		return
	}
	reason := w.obstacle(agreed.to, agreed.name)
	if reason == "" && w.state.State == "running" && agreed.to == anyone && ipn.CheckFunnelPort(agreed.port, w.self) != nil {
		reason = noPort
	}
	if reason != "" {
		w.close()
		w.refuse(reason)
	}
}

// refuse says why nobody is let in, with the page on which a person can change that. Tailscale may
// know a better page. It is asked afterwards, since the answer can take long.
func (w *service) refuse(reason why) {
	pages := map[why]string{needsHTTPS: namesPage, needsFunnel: rulesPage, noPort: rulesPage}
	n := w.opens
	w.speaker.say(shutAnswer{Hooks: w.hooksOnly, Kind: "shut", N: n, Why: reason, Link: pages[reason]})
	if reason != needsFunnel {
		return
	}
	tailscale := w.tailscale
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), visitTime)
		defer cancel()
		help, err := tailscale.QueryFeature(ctx, "funnel")
		if err != nil {
			return
		}
		link := cleanLink(help.URL)
		w.done <- func() {
			if link != "" && n == w.opens && !w.letting.Load() {
				w.speaker.say(pageAnswer{w.hooksOnly, "page", n, link})
			}
		}
	}()
}

func (w *service) open(to audience, name string) {
	w.close()
	reason := w.obstacle(to, name)
	if reason == "" && w.state.State != "running" {
		reason = notReady
	}
	if reason != "" {
		w.refuse(reason)
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	w.stop = cancel
	w.letting.Store(true)
	opening := &gate{to: to, name: name, port: w.port(to)}
	w.opening = opening
	go w.prepare(ctx, opening)
}

// prepare gets the certificate, for as long as it takes, and then has the gate opened.
func (w *service) prepare(ctx context.Context, opening *gate) {
	var current atomic.Pointer[tls.Certificate]
	renew := func() error {
		within, cancel := context.WithTimeout(ctx, 5*time.Minute)
		defer cancel()
		certificate, key, err := w.edition.certificate(within, w.tailscale, opening.name)
		if err != nil {
			return err
		}
		pair, err := tls.X509KeyPair(certificate, key)
		if err == nil {
			current.Store(&pair)
		}
		return err
	}
	wait := func(pause time.Duration) bool {
		select {
		case <-ctx.Done():
			return false
		case <-time.After(pause):
			return true
		}
	}
	pause := w.edition.pause
	for failed := 0; ; failed++ {
		w.speaker.say(certificateAnswer{w.hooksOnly, "certificate", failed})
		if renew() == nil {
			break
		}
		if !wait(pause) {
			return
		}
		pause = min(2*pause, longestPause)
	}
	settings := &tls.Config{
		MinVersion: tls.VersionTLS12,
		NextProtos: []string{"http/1.1"},
		GetCertificate: func(hello *tls.ClientHelloInfo) (*tls.Certificate, error) {
			if !strings.EqualFold(hello.ServerName, opening.name) {
				return nil, errors.New("another name")
			}
			return current.Load(), nil
		},
	}
	w.done <- func() {
		if ctx.Err() == nil {
			w.begin(opening, settings)
		}
	}
	for wait(certificateAge) {
		_ = renew()
	}
}

func (w *service) begin(opening *gate, settings *tls.Config) {
	if reason := w.obstacle(opening.to, opening.name); reason != "" || w.state.State != "running" {
		w.close()
		if reason == "" {
			reason = notReady
		}
		w.refuse(reason)
		return
	}
	at := ":" + strconv.Itoa(int(opening.port))
	err := w.within(func(context.Context) (err error) {
		if opening.to == anyone {
			opening.listener, err = w.server.ListenFunnel("tcp", at, tsnet.FunnelTLSConfig(settings))
			return err
		}
		plain, err := w.server.Listen("tcp", at)
		if err == nil {
			opening.listener = tls.NewListener(plain, settings)
		}
		return err
	})
	if err != nil {
		w.close()
		if w.within(w.restore) != nil {
			w.end(stuck)
		}
		w.refuse(notOpened)
		return
	}
	w.gate, w.opening = opening, nil
	w.speaker.say(openedAnswer{w.hooksOnly, "opened", w.opens, opening.to, opening.name, opening.port})
	own := w.own
	go func() {
		for {
			conn, err := opening.listener.Accept()
			if err != nil {
				return
			}
			go w.visitors.arrived(conn, opening.to, own, w.hooksOnly, func() bool { return !opening.shut.Load() })
		}
	}()
}

// close ends everything that is open or about to open. The program does not outlive a gate that it
// cannot close.
func (w *service) close() {
	w.letting.Store(false)
	w.opening = nil
	if w.stop != nil {
		w.stop()
		w.stop = nil
	}
	if w.gate == nil {
		return
	}
	closing := w.gate
	w.gate = nil
	closing.shut.Store(true)
	w.visitors.closeAll(w.hooksOnly)
	err := w.within(func(ctx context.Context) error {
		closing.listener.Close()
		return w.restore(ctx)
	})
	if err != nil {
		w.end(stuck)
	}
}

func allowed(gates ...*gate) map[ipn.HostPort]bool {
	ports := map[ipn.HostPort]bool{}
	for _, open := range gates {
		if open != nil && open.to == anyone {
			ports[ipn.HostPort(net.JoinHostPort(open.name, strconv.Itoa(int(open.port))))] = true
		}
	}
	return ports
}

func (w *way) restore(ctx context.Context) error {
	return w.tailscale.SetServeConfig(ctx, &ipn.ServeConfig{AllowFunnel: allowed(w.guests.gate, w.hooks.gate)})
}

func exact(config *ipn.ServeConfig, gates ...*gate) bool {
	want := allowed(gates...)
	if config == nil {
		return len(want) == 0
	}
	if len(config.TCP)+len(config.Web)+len(config.Services)+len(config.Foreground) > 0 {
		return false
	}
	for at, may := range config.AllowFunnel {
		if may && !want[at] {
			return false
		}
		if may {
			delete(want, at)
		}
	}
	return len(want) == 0
}

func (w *service) look(n uint32) {
	answer := servesAnswer{Hooks: w.hooksOnly, Kind: "serves", N: n}
	if w.gate != nil {
		answer.To, answer.Port = w.gate.to, w.gate.port
	}
	var config *ipn.ServeConfig
	if w.tailscale != nil {
		err := w.within(func(ctx context.Context) (err error) {
			config, err = w.tailscale.GetServeConfig(ctx)
			return err
		})
		if err != nil {
			w.end(noTailscale)
		}
	}
	answer.Exact = exact(config, w.guests.gate, w.hooks.gate)
	w.speaker.say(answer)
	if !answer.Exact && w.gate != nil {
		w.close()
		w.refuse(otherServes)
	}
}

// visit goes through the open gate as a guest would, under the public name and with a certificate
// that is checked, and brings back what it was answered. It never leaves the person's network.
func (w *service) visit(n uint32, ask []byte) {
	if w.visiting || w.gate == nil || len(w.own) == 0 {
		w.speaker.say(visitedAnswer{Hooks: w.hooksOnly, Kind: "visited", N: n, Problem: "shut"})
		return
	}
	w.visiting = true
	name, at := w.gate.name, netip.AddrPortFrom(w.own[0], w.gate.port).String()
	go func() {
		answer := visitedAnswer{Hooks: w.hooksOnly, Kind: "visited", N: n}
		ctx, cancel := context.WithTimeout(context.Background(), visitTime)
		defer cancel()
		answer.Got, answer.Problem = w.ask(ctx, name, at, ask)
		w.done <- func() {
			w.visiting = false
			w.speaker.say(answer)
		}
	}()
}

func (w *way) ask(ctx context.Context, name, at string, ask []byte) (got []byte, problem string) {
	conn, err := w.server.Dial(ctx, "tcp", at)
	if err != nil {
		return nil, "unreachable"
	}
	defer conn.Close()
	secured := tls.Client(conn, &tls.Config{ServerName: name, RootCAs: w.edition.roots, NextProtos: []string{"http/1.1"}})
	if err := secured.HandshakeContext(ctx); err != nil {
		return nil, "certificate"
	}
	secured.SetDeadline(time.Now().Add(visitTime))
	if _, err := secured.Write(ask); err != nil {
		return nil, "unanswered"
	}
	got, err = io.ReadAll(io.LimitReader(secured, maxGot))
	if err != nil || len(got) == 0 {
		return nil, "unanswered"
	}
	return got, ""
}

// signOut takes the device out of the person's network as far as Tailscale can be reached, and
// forgets its key in any case. The program ends with it.
func (w *way) signOut() {
	w.close()
	told := w.server == nil && !w.folder.known
	if !told {
		w.start()
		_ = w.within(func(ctx context.Context) error {
			ctx, cancel := context.WithTimeout(ctx, visitTime)
			defer cancel()
			for {
				status, err := w.tailscale.StatusWithoutPeers(ctx)
				if err != nil {
					return err
				}
				switch status.BackendState {
				case ipn.NeedsLogin.String():
					told = true
					return nil
				case ipn.Running.String(), ipn.NeedsMachineAuth.String():
					err := w.tailscale.Logout(ctx)
					told = err == nil
					return err
				}
				select {
				case <-ctx.Done():
					return ctx.Err()
				case <-time.After(100 * time.Millisecond):
				}
			}
		})
		w.server.Close()
	}
	if err := w.folder.forget(); err != nil {
		w.end(noFolder)
	}
	w.speaker.say(signedOutAnswer{"signed-out", told})
	os.Exit(0)
}
