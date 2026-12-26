package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"sync"
	"time"
)

const (
	controlFrame = 1
	dataFrame    = 2

	maxOrder = 8 << 10
	maxPiece = 32 << 10

	// window is how many bytes of a connection may be under way in one direction before the other
	// side has said that it passed them on.
	window = 128 << 10
	// maxAsk is the most that one visit of the program to itself may send, and maxGot what it reads.
	maxAsk = 1 << 10
	maxGot = 4 << 10
)

type audience string

const (
	nobody  audience = ""
	network audience = "network"
	anyone  audience = "anyone"
)

// order is what the server may say. None of its fields says where to connect to.
type order struct {
	Hooks bool   `json:"hooks,omitempty"`
	Kind  string `json:"kind"`
	// Home is a folder outside of the cage that "prove" tries to use.
	Home string `json:"home,omitempty"`
	// To and Name belong to "open": who may come, and the public name that a person confirmed. N is
	// its number, which "opened", "shut" and "page" repeat.
	To         audience `json:"to,omitempty"`
	Name       string   `json:"name,omitempty"`
	Connection uint32   `json:"connection,omitempty"`
	Bytes      int      `json:"bytes,omitempty"`
	N          uint32   `json:"n,omitempty"`
	// Ask is what "visit" sends to the program's own public name.
	Ask []byte `json:"ask,omitempty"`
}

func (o order) valid() bool {
	if o.Hooks && o.Kind != "open" && o.Kind != "look" && o.Kind != "shut" && o.Kind != "visit" {
		return false
	}
	rest := o
	rest.Kind = ""
	switch o.Kind {
	case "resume", "sign-in", "sign-out", "shut":
	case "prove":
		rest.Home = ""
		if o.Home == "" || o.Home[0] != '/' {
			return false
		}
	case "open":
		rest.To, rest.Name, rest.N = "", "", 0
		if o.To != network && o.To != anyone || !plainName(o.Name) || o.N == 0 {
			return false
		}
	case "look", "ping":
		rest.N = 0
	case "visit":
		rest.N, rest.Ask = 0, nil
		if len(o.Ask) == 0 || len(o.Ask) > maxAsk {
			return false
		}
	case "close":
		rest.Connection = 0
		if o.Connection == 0 {
			return false
		}
	case "sent":
		rest.Connection, rest.Bytes = 0, 0
		if o.Connection == 0 || o.Bytes <= 0 || o.Bytes > window {
			return false
		}
	default:
		return false
	}
	return rest.Home == "" && rest.To == "" && rest.Name == "" && rest.Connection == 0 &&
		rest.Bytes == 0 && rest.N == 0 && rest.Ask == nil
}

type readyAnswer struct {
	Kind      string `json:"kind"`
	Pid       int    `json:"pid"`
	Version   string `json:"version"`
	Tailscale string `json:"tailscale"`
	// Built is in milliseconds since 1970.
	Built int64 `json:"built"`
	// Landlock is the version of the kernel's part of the cage.
	Landlock int `json:"landlock"`
	// Device says that the folder holds a device that was signed in here.
	Device bool `json:"device"`
	// Moved says that the folder came from elsewhere, and that the device in it was forgotten.
	Moved bool `json:"moved"`
}

type proofAnswer struct {
	Kind  string            `json:"kind"`
	Proof map[string]string `json:"proof"`
}

type stateAnswer struct {
	Kind  string `json:"kind"`
	State string `json:"state"`
	Name  string `json:"name,omitempty"`
	Link  string `json:"link,omitempty"`
	// Online says that Tailscale can be reached.
	Online bool `json:"online"`
	HTTPS  bool `json:"https"`
	Funnel bool `json:"funnel"`
	// Until is when the device has to be signed in anew, in milliseconds since 1970, or 0.
	Until int64 `json:"until"`
}

// certificateAnswer says that the certificate is being asked for, after so many failed tries.
type certificateAnswer struct {
	Hooks  bool   `json:"hooks,omitempty"`
	Kind   string `json:"kind"`
	Failed int    `json:"failed"`
}

type openedAnswer struct {
	Hooks bool     `json:"hooks,omitempty"`
	Kind  string   `json:"kind"`
	N     uint32   `json:"n"`
	To    audience `json:"to"`
	Name  string   `json:"name"`
	Port  uint16   `json:"port"`
}

type shutAnswer struct {
	Hooks bool   `json:"hooks,omitempty"`
	Kind  string `json:"kind"`
	// N is the number of the last "open", or 0 before the first.
	N    uint32 `json:"n"`
	Why  why    `json:"why"`
	Link string `json:"link,omitempty"`
}

// pageAnswer names a better page than the "shut" before it did.
type pageAnswer struct {
	Hooks bool   `json:"hooks,omitempty"`
	Kind  string `json:"kind"`
	N     uint32 `json:"n"`
	Link  string `json:"link"`
}

type servesAnswer struct {
	Hooks bool     `json:"hooks,omitempty"`
	Kind  string   `json:"kind"`
	N     uint32   `json:"n"`
	To    audience `json:"to"`
	Port  uint16   `json:"port"`
	// Exact says that the device serves this one port to these people, and nothing else.
	Exact bool `json:"exact"`
}

type visitedAnswer struct {
	Hooks   bool   `json:"hooks,omitempty"`
	Kind    string `json:"kind"`
	N       uint32 `json:"n"`
	Got     []byte `json:"got,omitempty"`
	Problem string `json:"problem,omitempty"`
}

type connectionAnswer struct {
	Hooks      bool   `json:"hooks,omitempty"`
	Kind       string `json:"kind"`
	Connection uint32 `json:"connection"`
	Address    string `json:"address"`
	// Own says that the program itself is the visitor.
	Own bool `json:"own"`
}

type closeAnswer struct {
	Kind       string `json:"kind"`
	Connection uint32 `json:"connection"`
}

type sentAnswer struct {
	Kind       string `json:"kind"`
	Connection uint32 `json:"connection"`
	Bytes      int    `json:"bytes"`
}

type signedOutAnswer struct {
	Kind string `json:"kind"`
	// Told says that Tailscale confirmed it.
	Told bool `json:"told"`
}

type pongAnswer struct {
	Kind string `json:"kind"`
	N    uint32 `json:"n"`
}

// cannotAnswer is the last thing that the program says.
type cannotAnswer struct {
	Kind string `json:"kind"`
	Why  why    `json:"why"`
}

var errBroken = errors.New("the server broke a rule of the frames")

// frames reads what the server sends. Any error ends the program.
type frames struct {
	from io.Reader
	body [1 + 4 + maxPiece]byte
}

// next returns an order, or a piece of the connection with the given number. The piece is good
// until the next call.
func (f *frames) next() (order, uint32, []byte, error) {
	var head [4]byte
	if _, err := io.ReadFull(f.from, head[:]); err != nil {
		return order{}, 0, nil, err
	}
	length := binary.BigEndian.Uint32(head[:])
	if length < 2 || length > uint32(len(f.body)) {
		return order{}, 0, nil, errBroken
	}
	body := f.body[:length]
	if _, err := io.ReadFull(f.from, body); err != nil {
		return order{}, 0, nil, err
	}
	switch body[0] {
	case controlFrame:
		var said order
		if length > 1+maxOrder || strictly(body[1:], &said) != nil || !said.valid() {
			return order{}, 0, nil, errBroken
		}
		return said, 0, nil, nil
	case dataFrame:
		if length < 1+4+1 {
			return order{}, 0, nil, errBroken
		}
		connection := binary.BigEndian.Uint32(body[1:])
		if connection == 0 {
			return order{}, 0, nil, errBroken
		}
		return order{}, connection, body[5:], nil
	}
	return order{}, 0, nil, errBroken
}

func strictly(text []byte, into any) error {
	decoder := json.NewDecoder(bytes.NewReader(text))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(into); err != nil {
		return err
	}
	if _, err := decoder.Token(); err != io.EOF {
		return errBroken
	}
	return nil
}

// speaker writes frames to the server, each as a whole.
type speaker struct {
	mu sync.Mutex
	to io.Writer
	// unread is how long the server may leave a frame unread.
	unread time.Duration
	// lost is called when the server can no longer be told.
	lost func()
}

func (s *speaker) say(answer any) {
	text, err := json.Marshal(answer)
	if err != nil {
		panic("an answer cannot be written")
	}
	s.write(controlFrame, nil, text)
}

func (s *speaker) data(connection uint32, piece []byte) {
	s.write(dataFrame, binary.BigEndian.AppendUint32(nil, connection), piece)
}

func (s *speaker) write(kind byte, head, body []byte) {
	frame := make([]byte, 0, 4+1+len(head)+len(body))
	frame = binary.BigEndian.AppendUint32(frame, uint32(1+len(head)+len(body)))
	frame = append(frame, kind)
	frame = append(frame, head...)
	frame = append(frame, body...)
	s.mu.Lock()
	defer s.mu.Unlock()
	defer time.AfterFunc(s.unread, s.lost).Stop()
	if _, err := s.to.Write(frame); err != nil {
		s.lost()
	}
}
