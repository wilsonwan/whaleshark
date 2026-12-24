package main

import (
	"crypto/tls"
	"net"
	"net/netip"
	"sync"
	"time"

	"tailscale.com/ipn"
)

const (
	maxVisitors       = 512
	maxGreetings      = 256
	maxGreetingsOfOne = 8

	greetingTime = 10 * time.Second
	writeTime    = time.Minute
	farewellTime = 10 * time.Second
)

// visitor is one connection from outside, of which the server has the other end.
type visitor struct {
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

type visitors struct {
	speaker *speaker
	// broken is called when the server breaks a rule.
	broken func()

	mu        sync.Mutex
	last      uint32
	all       map[uint32]*visitor
	greetings map[netip.Prefix]int
	greeting  int
}

func newVisitors(speaker *speaker, broken func()) *visitors {
	return &visitors{speaker: speaker, broken: broken, all: map[uint32]*visitor{}, greetings: map[netip.Prefix]int{}}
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

// oneOf is the address that counts as one visitor: a /64 of IPv6 belongs to one household.
func oneOf(address netip.Addr) netip.Prefix {
	bits := 32
	if address.Is6() {
		bits = 64
	}
	prefix, _ := address.WithZone("").Prefix(bits)
	return prefix
}

func (v *visitors) greet(one netip.Prefix, own bool) bool {
	v.mu.Lock()
	defer v.mu.Unlock()
	if !own && (v.greeting >= maxGreetings || v.greetings[one] >= maxGreetingsOfOne || len(v.all) >= maxVisitors) {
		return false
	}
	v.greeting++
	v.greetings[one]++
	return true
}

func (v *visitors) greeted(one netip.Prefix) {
	v.mu.Lock()
	defer v.mu.Unlock()
	v.greeting--
	if v.greetings[one]--; v.greetings[one] == 0 {
		delete(v.greetings, one)
	}
}

// arrived takes a connection that a listener accepted. still says whether the gate that it came
// through is open yet.
func (v *visitors) arrived(conn net.Conn, to audience, own []netip.Addr, still func() bool) {
	address, outside, ok := addressOf(conn)
	if !ok || outside && to != anyone {
		conn.Close()
		return
	}
	mine := false
	for _, each := range own {
		mine = mine || !outside && each == address
	}
	one := oneOf(address)
	if !v.greet(one, mine) {
		conn.Close()
		return
	}
	conn.SetDeadline(time.Now().Add(greetingTime))
	secured, is := conn.(*tls.Conn)
	failed := !is || secured.Handshake() != nil
	v.greeted(one)
	if failed {
		conn.Close()
		return
	}
	conn.SetDeadline(time.Time{})
	each := &visitor{conn: conn, credit: window}
	each.changed = sync.NewCond(&each.mu)
	v.mu.Lock()
	if !still() || !mine && len(v.all) >= maxVisitors {
		v.mu.Unlock()
		conn.Close()
		return
	}
	v.last++
	each.number = v.last
	v.all[each.number] = each
	v.speaker.say(connectionAnswer{"connection", each.number, address.WithZone("").String(), mine})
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
		if n > 0 {
			each.mu.Lock()
			each.credit -= n
			ending := each.ending
			each.mu.Unlock()
			if ending {
				return
			}
			v.speaker.data(each.number, piece[:n])
		}
		if err != nil {
			v.leave(each)
			return
		}
	}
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
			v.leave(each)
			return
		}
		each.mu.Lock()
		each.owed -= len(piece)
		told := !each.ending && !each.gone
		each.mu.Unlock()
		if told {
			v.speaker.say(sentAnswer{"sent", each.number, len(piece)})
		}
	}
}

// leave ends a connection, and tells the server unless it was the server that ended it.
func (v *visitors) leave(each *visitor) {
	v.mu.Lock()
	_, there := v.all[each.number]
	delete(v.all, each.number)
	v.mu.Unlock()
	each.mu.Lock()
	each.gone = true
	each.changed.Broadcast()
	tell := there && !each.ending
	each.mu.Unlock()
	each.conn.Close()
	if tell {
		v.speaker.say(closeAnswer{"close", each.number})
	}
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
	if each.ending || each.owed+len(piece) > window {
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
	defer each.mu.Unlock()
	if each.ending {
		v.broken()
		return
	}
	each.ending = true
	each.changed.Broadcast()
	time.AfterFunc(farewellTime, func() { each.conn.Close() })
}

// closeAll ends every connection at once.
func (v *visitors) closeAll() {
	v.mu.Lock()
	all := make([]*visitor, 0, len(v.all))
	for _, each := range v.all {
		all = append(all, each)
	}
	v.mu.Unlock()
	for _, each := range all {
		v.leave(each)
	}
}
