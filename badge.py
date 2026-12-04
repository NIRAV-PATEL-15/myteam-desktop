#!/usr/bin/env python3
"""Dock badge helper for Ubuntu Dock / Dash to Dock.

Reads unread counts (one integer per line) from stdin and publishes them via
the com.canonical.Unity.LauncherEntry D-Bus API. It has to stay running: the
dock drops the badge when the sending connection goes away. Exits when stdin
closes (i.e. when the app quits).
"""
import sys
import threading

import gi

gi.require_version('Gio', '2.0')
from gi.repository import Gio, GLib  # noqa: E402

APP_URI = 'application://' + (sys.argv[1] if len(sys.argv) > 1 else 'myteam.desktop')
OBJECT_PATH = '/com/canonical/unity/launcherentry/myteam'

bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
loop = GLib.MainLoop()


def emit(count):
    props = {
        'count': GLib.Variant('x', count),
        'count-visible': GLib.Variant('b', count > 0),
    }
    bus.emit_signal(None, OBJECT_PATH, 'com.canonical.Unity.LauncherEntry', 'Update',
                    GLib.Variant('(sa{sv})', (APP_URI, props)))
    bus.flush_sync(None)


def read_stdin():
    for line in sys.stdin:
        try:
            n = max(0, int(line.strip() or 0))
        except ValueError:
            continue
        GLib.idle_add(emit, n)
    GLib.idle_add(emit, 0)
    GLib.idle_add(loop.quit)


threading.Thread(target=read_stdin, daemon=True).start()
loop.run()
