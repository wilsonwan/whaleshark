package main

import (
	"crypto/tls"
	"errors"
	"net"
	"reflect"
	"unsafe"

	"gvisor.dev/gvisor/pkg/tcpip"
	"gvisor.dev/gvisor/pkg/tcpip/adapters/gonet"
	"gvisor.dev/gvisor/pkg/tcpip/transport/tcp"
	"tailscale.com/ipn"
	"tailscale.com/tsnet"
)

// buffer is what Tailscale may hold for one connection in each direction. Its own limits are 1 MB
// at first, and later 6 MB to send and 8 MB received.
const buffer = 128 << 10

// limitBuffers holds for the connections that are made after it. What a visitor sends has a limit
// of its own that does not follow this one, so limitReceived is needed too.
func limitBuffers(server *tsnet.Server) error {
	network, _ := server.Sys().Netstack.GetOK()
	limited, ok := network.(interface {
		SetTransportProtocolOption(tcpip.TransportProtocolNumber, tcpip.SettableTransportProtocolOption) tcpip.Error
	})
	if !ok {
		return errors.New("the buffers cannot be limited")
	}
	receive := tcpip.TCPReceiveBufferSizeRangeOption{Min: tcp.MinBufferSize, Default: buffer, Max: buffer}
	send := tcpip.TCPSendBufferSizeRangeOption{Min: tcp.MinBufferSize, Default: buffer, Max: buffer}
	for _, option := range []tcpip.SettableTransportProtocolOption{&receive, &send} {
		if err := limited.SetTransportProtocolOption(tcp.ProtocolNumber, option); err != nil {
			return errors.New(err.String())
		}
	}
	return nil
}

// endpointOf is Tailscale's end of a connection, or nil when it is not one of Tailscale's.
func endpointOf(conn net.Conn) tcpip.Endpoint {
	for {
		switch each := conn.(type) {
		case *tls.Conn:
			conn = each.NetConn()
		case *ipn.FunnelConn:
			conn = each.Conn
		case *gonet.TCPConn:
			// The type has no way to reset a connection, and hides the endpoint that has one.
			field := reflect.ValueOf(each).Elem().FieldByName("ep")
			if !field.IsValid() || field.Type() != reflect.TypeFor[tcpip.Endpoint]() {
				return nil
			}
			return *(*tcpip.Endpoint)(unsafe.Pointer(field.UnsafeAddr()))
		default:
			return nil
		}
	}
}

func limitReceived(conn net.Conn) {
	if endpoint := endpointOf(conn); endpoint != nil {
		endpoint.SocketOptions().SetReceiveBufferSize(buffer, true)
	}
}

// cut ends a connection at once, also one that was closed before. Tailscale keeps what a closed one
// did not deliver for as long as the other side is there, even if that side never takes it.
func cut(conn net.Conn) {
	if endpoint := endpointOf(conn); endpoint != nil {
		endpoint.Abort()
	}
	conn.Close()
}
