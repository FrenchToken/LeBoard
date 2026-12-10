"""Read only system clocks. No power logs, settings, jobs, or user files."""
import ctypes
import json
import sys
import time

if sys.platform != 'darwin':
    raise SystemExit('SLEEP_CLOCK_UNAVAILABLE')


class Timebase(ctypes.Structure):
    _fields_ = [('numer', ctypes.c_uint32), ('denom', ctypes.c_uint32)]


lib = ctypes.CDLL('/usr/lib/libSystem.B.dylib')
lib.mach_absolute_time.restype = ctypes.c_uint64
lib.mach_continuous_time.restype = ctypes.c_uint64
lib.mach_timebase_info.argtypes = [ctypes.POINTER(Timebase)]
base = Timebase()
if lib.mach_timebase_info(ctypes.byref(base)) != 0 or not base.denom:
    raise SystemExit('SLEEP_CLOCK_UNAVAILABLE')

# These counters share a boot origin. Only the continuous clock counts sleep.
# Bracket the calls so the consumer can subtract measurement uncertainty.
before = lib.mach_continuous_time()
awake = lib.mach_absolute_time()
after = lib.mach_continuous_time()
wall = time.time_ns()
scale = base.numer / base.denom / 1_000_000
print(json.dumps({'wallMs': wall / 1_000_000, 'continuousMs': after * scale,
                  'awakeMs': awake * scale, 'uncertaintyMs': (after - before) * scale}))
