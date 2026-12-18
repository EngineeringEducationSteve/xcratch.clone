# Paste into a SPIKE Python project and download it to a free hub slot.
import time
import hub
import motor
from hub import port

PORTS = (port.A, port.B, port.C, port.D, port.E, port.F)
SIGNATURE = b"FSP1"
TIMEOUT_MS = 1200
latest = None


def receive(data):
    global latest
    try:
        packet = data.encode() if isinstance(data, str) else bytes(data)
        if packet.startswith(b"FSP1,"):
            speeds = tuple(int(value) for value in packet[5:].split(b","))
        elif len(packet) == 10 and packet[:4] == SIGNATURE:
            speeds = tuple(value - 100 for value in packet[4:])
        else:
            return
        if len(speeds) == 6 and all(-100 <= speed <= 100 for speed in speeds):
            latest = (time.ticks_ms(), speeds)
    except (TypeError, ValueError):
        pass


try:
    tunnel = hub.config["module_tunnel"]
    tunnel.callback(receive)
except (AttributeError, KeyError, OSError, TypeError) as error:
    print("@@FSP1:ERROR " + str(error))
    raise

print("@@FSP1:READY")
last_message = None
running = [0] * len(PORTS)
reported_errors = set()

try:
    while True:
        message = latest
        now = time.ticks_ms()
        if message is not None:
            received_at, requested = message
            fresh = time.ticks_diff(now, received_at) < TIMEOUT_MS
            for i, output in enumerate(PORTS):
                speed = requested[i] if fresh else 0
                if speed != running[i]:
                    try:
                        if speed:
                            motor.run(output, speed * 10)
                        else:
                            motor.stop(output)
                        running[i] = speed
                        reported_errors.discard(i)
                    except (OSError, ValueError, TypeError) as error:
                        if i not in reported_errors:
                            print("@@FSP1:MOTOR " + "ABCDEF"[i] + " " + str(error))
                            reported_errors.add(i)

            if message is not last_message:
                last_message = message
                try:
                    tunnel.send(SIGNATURE + b"\x01")
                except (OSError, TypeError, ValueError):
                    pass
                print("@@FSP1:ACK")
        time.sleep_ms(20)
finally:
    for i, output in enumerate(PORTS):
        if running[i]:
            try:
                motor.stop(output)
            except (OSError, ValueError):
                pass
