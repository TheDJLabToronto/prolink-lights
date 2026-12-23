#!/usr/bin/env python3
"""Prolink Lights standalone Brick Pro application."""
import os
import sys
import pygame

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if os.path.join(BASE, 'app') not in sys.path:
    sys.path.insert(0, os.path.join(BASE, 'app'))

from net import Backend  # noqa: E402
from ui import UI, W, H  # noqa: E402


def main():
    host = os.environ.get('PROLINK_LIGHTS_HOST', '127.0.0.1')
    port = int(os.environ.get('PROLINK_LIGHTS_PORT', '4780'))
    backend = Backend(host, port)
    backend.start()

    pygame.display.init()
    pygame.font.init()
    flags = 0
    if os.environ.get('PROLINK_LIGHTS_WINDOWED', '0') != '1':
        flags |= pygame.FULLSCREEN
    screen = pygame.display.set_mode((W, H), flags)
    pygame.display.set_caption('Prolink Lights')
    pygame.mouse.set_visible(False)

    ui = UI(screen, backend, BASE)
    clock = pygame.time.Clock()
    try:
        while not ui.quit_requested:
            for event in pygame.event.get():
                ui.handle_event(event)
            ui.update(clock.tick(30) / 1000.0)
            ui.draw()
            pygame.display.flip()
    finally:
        backend.stop()
        pygame.quit()


if __name__ == '__main__':
    main()
