# Brings up the loopback interface inside a fresh network namespace, for machines without `ip`.
# Run as the namespace's root (unshare --net --map-root-user). Tests that start a server on 127.0.0.1
# need it; nothing else is reachable from the namespace.
import fcntl
import socket
import struct

SIOCGIFFLAGS, SIOCSIFFLAGS, IFF_UP = 0x8913, 0x8914, 0x1
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
flags = struct.unpack('16sH', fcntl.ioctl(s, SIOCGIFFLAGS, struct.pack('16sH', b'lo', 0)))[1]
fcntl.ioctl(s, SIOCSIFFLAGS, struct.pack('16sH', b'lo', flags | IFF_UP))
