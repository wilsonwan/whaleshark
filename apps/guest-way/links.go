package main

import (
	"net/url"
	"strings"
)

const (
	maxLink = 300
	maxName = 253

	machinesPage = "https://login.tailscale.com/admin/machines"
	namesPage    = "https://login.tailscale.com/admin/dns"
	rulesPage    = "https://login.tailscale.com/admin/acls"
)

// cleanLink returns a link that a person may be shown, or "" when it does not lead to the pages of
// Tailscale on which a person signs in and allows things.
func cleanLink(text string) string {
	if text == "" || len(text) > maxLink {
		return ""
	}
	for _, letter := range []byte(text) {
		if letter <= ' ' || letter > '~' || strings.IndexByte("\"'<>\\`{}|^", letter) >= 0 {
			return ""
		}
	}
	link, err := url.Parse(text)
	if err != nil || link.User != nil || link.Opaque != "" || !linkFromTailscale(link) {
		return ""
	}
	return link.String()
}

// plainName says whether text is a whole name of a host in lower case.
func plainName(text string) bool {
	if len(text) > maxName || strings.Count(text, ".") < 2 {
		return false
	}
	for _, label := range strings.Split(text, ".") {
		if label == "" || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for _, letter := range []byte(label) {
			if letter != '-' && (letter < '0' || letter > '9') && (letter < 'a' || letter > 'z') {
				return false
			}
		}
	}
	return true
}
