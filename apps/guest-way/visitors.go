package main

import (
	"crypto/tls"
	"net"
	"net/netip"
	"slices"
	"sync"
	"time"

	"tailscale.com/ipn"
)

const (
	// maxVisitors counts those who are leaving too. The server takes fewer, so that it can choose who
	// has to go when many come.
	maxVisitors = 600

	// The most hand-shakes at one time: of everybody, of one IPv6 /48, and of one address or /64.
	maxGreetings       = 256
	maxGreetingsOfWide = 32
	maxGreetingsOfOne  = 16

	greetingTime = 10 * time.Second
	writeTime    = time.Minute
	farewellTime = 10 * time.Second
)

// visitor is one connection from outside, of which the server has the other end.
type visitor struct {
	hooks  bool
	number uint32
	conn   net.Conn

	mu      sync.Mutex
	changed *sync.Cond
	// credit is how many bytes the server still takes.
	credit int
	// waiting is what the visitor did not get yet, and owed how much of it the server was not told.
	waiting [][]byte
	owed    int
	ending  bool
	gone    bool
}

// greeting is a connection that did not show yet that it speaks TLS.
type greeting struct {
	conn net.Conn
	// own says that it is the program's own visit, which counts for nobody.
	own       bool
	one, wide netip.Prefix
}

type visitors struct {
	speaker *speaker
	// broken is called when the server breaks a rule.
	broken func()

	mu   sync.Mutex
	last uint32
	all  map[uint32]*visitor
	// leaving begins with the oldest. Their connections ended, and they may still take the last bytes.
	leaving []*visitor
	// greetings begins with the oldest.
	greetings []*greeting
}

func newVisitors(speaker *speaker, broken func()) *visitors {
	return &visitors{speaker: speaker, broken: broken, all: map[uint32]*visitor{}}
}

// addressOf is where a connection came from, and whether that is the public internet.
func addressOf(conn net.Conn) (address netip.Addr, outside, ok bool) {
	if secured, is := conn.(*tls.Conn); is {
		conn = secured.NetConn()
	}
	if funnel, is := conn.(*ipn.FunnelConn); is {
		return funnel.Src.Addr().Unmap(), true, funnel.Src.IsValid()
	}
	from, err := netip.ParseAddrPort(conn.RemoteAddr().String())
	return from.Addr().Unmap(), false, err == nil
}

// tailnets holds the addresses that Tailscale gives to devices. Everybody's are in it.
var tailnets = netip.MustParsePrefix("fd7a:115c:a1e0::/48")

// groupsOf returns the address that counts as one visitor and the wider one around it. A /64 of
// IPv6 belongs to one household, and a /48 is the most that one customer usually gets.
func groupsOf(address netip.Addr) (one, wide netip.Prefix) {
	address = address.WithZone("")
	bits := address.BitLen()
	one = netip.PrefixFrom(address, bits)
	if address.Is4() || tailnets.Contains(address) {
		return one, one
	}
	one, _ = address.Prefix(64)
	wide, _ = address.Prefix(48)
	return one, wide
}

// greet finds a place for a hand-shake. Where there is none left, the oldest one gives up its own,
// so that nobody can keep the places by saying nothing.
func (v *visitors) greet(conn net.Conn, address netip.Addr, own bool) (*greeting, bool) {
	each := &greeting{conn: conn, own: own}
	if own {
		return each, true
	}
	each.one, each.wide = groupsOf(address)
	v.mu.Lock()
	defer v.mu.Unlock()
	if len(v.all) >= maxVisitors {
		return nil, false
	}
	v.makeRoom(maxGreetingsOfOne, func(other *greeting) bool { return other.one == each.one })
	v.makeRoom(maxGreetingsOfWide, func(other *greeting) bool { return other.wide == each.wide })
	v.makeRoom(maxGreetings, func(*greeting) bool { return true })
	v.greetings = append(v.greetings, each)
	return each, true
}

func (v *visitors) makeRoom(most int, among func(*greeting) bool) {
	count, oldest := 0, -1
	for at, each := range v.greetings {
		if among(each) {
			if count++; oldest < 0 {
				oldest = at
			}
		}
	}
	if count >= most {
		go cut(v.greetings[oldest].conn)
		v.greetings = slices.Delete(v.greetings, oldest, oldest+1)
	}
}

// greeted gives the place back. It says whether the hand-shake still had one.
func (v *visitors) greeted(each *greeting) bool {
	if each.own {
		return true
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	at := slices.Index(v.greetings, each)
	if at < 0 {
		return false
	}
	v.greetings = slices.Delete(v.greetings, at, at+1)
	return true
}

// arrived takes a connection that a listener accepted. still says whether the gate that it came
// through is open yet.
func (v *visitors) arrived(conn net.Conn, to audience, own []netip.Addr, hooks bool, still func() bool) {
	address, outside, ok := addressOf(conn)
	if !ok || outside && to != anyone {
		cut(conn)
		return
	}
	limitReceived(conn)
	mine := false
	for _, each := range own {
		mine = mine || !outside && each == address
	}
	place, ok := v.greet(conn, address, mine)
	if !ok {
		cut(conn)
		return
	}
	conn.SetDeadline(time.Now().Add(greetingTime))
	secured, is := conn.(*tls.Conn)
	failed := !is || secured.Handshake() != nil
	if !v.greeted(place) || failed {
		cut(conn)
		return
	}
	conn.SetDeadline(time.Time{})
	each := &visitor{hooks: hooks, conn: conn, credit: window}
	each.changed = sync.NewCond(&each.mu)
	v.mu.Lock()
	if !still() || !mine && len(v.all) >= maxVisitors {
		v.mu.Unlock()
		cut(conn)
		return
	}
	if len(v.leaving) > 0 && len(v.all)+len(v.leaving) >= maxVisitors {
		go cut(v.leaving[0].conn)
		v.leaving = slices.Delete(v.leaving, 0, 1)
	}
	v.last++
	each.number = v.last
	v.all[each.number] = each
	v.speaker.say(connectionAnswer{hooks, "connection", each.number, address.WithZone("").String(), mine})
	v.mu.Unlock()
	go v.write(each)
	v.read(each)
}

func (v *visitors) read(each *visitor) {
	piece := make([]byte, maxPiece)
	for {
		each.mu.Lock()
		for each.credit == 0 && !each.gone {
			each.changed.Wait()
		}
		most, gone := min(each.credit, len(piece)), each.gone
		each.mu.Unlock()
		if gone {
			return
		}
		n, err := each.conn.Read(piece[:most])
		if n > 0 && !v.pass(each, piece[:n]) {
			return
		}
		if err != nil {
			v.leave(each)
			return
		}
	}
}

// pass gives the server what a visitor said, unless the connection ended meanwhile. Nothing follows
// the word that it ended.
func (v *visitors) pass(each *visitor, piece []byte) bool {
	each.mu.Lock()
	defer each.mu.Unlock()
	if each.ending || each.gone {
		return false
	}
	each.credit -= len(piece)
	v.speaker.data(each.number, piece)
	return true
}

func (v *visitors) write(each *visitor) {
	for {
		each.mu.Lock()
		for len(each.waiting) == 0 && !each.ending && !each.gone {
			each.changed.Wait()
		}
		if each.gone || len(each.waiting) == 0 {
			each.mu.Unlock()
			v.leave(each)
			return
		}
		piece := each.waiting[0]
		each.waiting = each.waiting[1:]
		each.mu.Unlock()
		each.conn.SetWriteDeadline(time.Now().Add(writeTime))
		if _, err := each.conn.Write(piece); err != nil {
			v.part(each)
			cut(each.conn)
			return
		}
		each.mu.Lock()
		each.owed -= len(piece)
		if !each.ending && !each.gone {
			v.speaker.say(sentAnswer{"sent", each.number, len(piece)})
		}
		each.mu.Unlock()
	}
}

// leave ends a connection, and tells the server unless it was the server that ended it.
func (v *visitors) leave(each *visitor) {
	v.part(each)
	each.conn.Close()
}

func (v *visitors) part(each *visitor) {
	v.mu.Lock()
	_, there := v.all[each.number]
	v.retire(each)
	v.mu.Unlock()
	each.mu.Lock()
	each.gone = true
	each.changed.Broadcast()
	tell := there && !each.ending
	each.mu.Unlock()
	if tell {
		v.speaker.say(closeAnswer{"close", each.number})
	}
}

// retire gives a connection that ended the time for its farewell.
func (v *visitors) retire(each *visitor) {
	if _, there := v.all[each.number]; !there {
		return
	}
	delete(v.all, each.number)
	v.leaving = append(v.leaving, each)
	time.AfterFunc(farewellTime, func() {
		v.mu.Lock()
		v.leaving = slices.DeleteFunc(v.leaving, func(other *visitor) bool { return other == each })
		v.mu.Unlock()
		cut(each.conn)
	})
}

// find returns a connection, or nil when it ended before the server could know. A number that was
// never given breaks the rules.
func (v *visitors) find(number uint32) *visitor {
	v.mu.Lock()
	each, last := v.all[number], v.last
	v.mu.Unlock()
	if number > last {
		v.broken()
	}
	return each
}

func (v *visitors) data(number uint32, piece []byte) {
	each := v.find(number)
	if each == nil {
		return
	}
	each.mu.Lock()
	defer each.mu.Unlock()
	if each.owed+len(piece) > window {
		v.broken()
		return
	}
	each.owed += len(piece)
	each.waiting = append(each.waiting, append([]byte(nil), piece...))
	each.changed.Broadcast()
}

func (v *visitors) sent(number uint32, bytes int) {
	each := v.find(number)
	if each == nil {
		return
	}
	each.mu.Lock()
	defer each.mu.Unlock()
	if each.credit+bytes > window {
		v.broken()
		return
	}
	each.credit += bytes
	each.changed.Broadcast()
}

// close ends a connection once the visitor has what the server sent before.
func (v *visitors) close(number uint32) {
	each := v.find(number)
	if each == nil {
		return
	}
	each.mu.Lock()
	each.ending = true
	each.changed.Broadcast()
	each.mu.Unlock()
	v.mu.Lock()
	v.retire(each)
	v.mu.Unlock()
}

// closeAll ends every connection at once. A visitor who takes no bytes holds up the farewell alone.
func (v *visitors) closeAll(hooks bool) {
	v.mu.Lock()
	all := make([]*visitor, 0, len(v.all))
	for _, each := range v.all {
		if each.hooks == hooks {
			all = append(all, each)
		}
	}
	v.mu.Unlock()
	for _, each := range all {
		v.part(each)
		go each.conn.Close()
	}
}
