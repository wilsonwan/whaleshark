package main

import "golang.org/x/sys/unix"

const processor = unix.AUDIT_ARCH_AARCH64

var processorCalls = []uint32{unix.SYS_FSTATAT}
