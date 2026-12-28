import importlib.abc
import io
import json
import os
import sys
import types
import unittest
from unittest import mock

import numpy as np

SRC_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', 'src'))
if SRC_DIR not in sys.path:
    sys.path.insert(0, SRC_DIR)

from analysis import live
from analysis.config import RealtimeConfig
from analysis.events import BAR, BEAT, DROP, SILENCE, SOUND, TRANSITION
from analysis.realtime import StreamingAnalyzer


def _tone(sr, seconds, freqs, amp=0.4):
    t = np.arange(int(sr * seconds), dtype=np.float32) / sr
    sig = sum(np.sin(2.0 * np.pi * f * t) for f in freqs) * (amp / len(freqs))
    return sig.astype(np.float32)


def _beat_track(sr, seconds, bpm=120.0, amp=0.5, end_amp=None):
    n = int(sr * seconds)
    t = np.arange(n, dtype=np.float32) / sr
    env = np.linspace(amp, amp if end_amp is None else end_amp, n, dtype=np.float32)
    sig = 0.25 * env * np.sin(2.0 * np.pi * 220.0 * t)
    beat_sec = 60.0 / bpm
    beat_len = int(0.12 * sr)
    bt = np.arange(beat_len, dtype=np.float32) / sr
    kick = np.sin(2.0 * np.pi * (55.0 + 90.0 * np.exp(-bt * 35.0)) * bt) * np.exp(-bt * 25.0)
    pos = 0.0
    while pos < seconds:
        idx = int(pos * sr)
        end = min(n, idx + beat_len)
        sig[idx:end] += env[idx:end] * kick[:end - idx]
        pos += beat_sec
    return sig.astype(np.float32)


def _make_fake_soundcard(fail_open_times=0, hops_before_stop=8):
    calls = {'open': 0}

    class FakeRecorder:
        def __init__(self):
            self._count = 0

        def __enter__(self):
            return self

        def __exit__(self, *_exc):
            return False

        def record(self, numframes):
            if self._count >= hops_before_stop:
                raise KeyboardInterrupt()
            self._count += 1
            t = np.arange(numframes, dtype=np.float32) / live.SAMPLE_RATE
            return (0.3 * np.sin(2.0 * np.pi * 440.0 * t)).astype(np.float32)

    class FakeDevice:
        def __init__(self, name):
            self.name = name
            self.id = name

        def recorder(self, samplerate, blocksize):
            return FakeRecorder()

    mod = types.ModuleType('soundcard')

    def default_speaker():
        calls['open'] += 1
        if calls['open'] <= fail_open_times:
            raise ConnectionRefusedError('PulseAudio socket refused')
        return FakeDevice('Fake Loopback Output')

    def get_microphone(id=None, include_loopback=False):
        return FakeDevice(id or 'Fake Loopback Output')

    mod.default_speaker = default_speaker
    mod.get_microphone = get_microphone
    return mod


class _FlakySoundcardFinder(importlib.abc.MetaPathFinder, importlib.abc.Loader):
    """Raises a transient socket error on the first import, then provides a stub backend."""

    def __init__(self, module, fail_imports=1):
        self._module = module
        self._remaining = fail_imports

    def find_spec(self, fullname, path=None, target=None):
        if fullname != 'soundcard':
            return None
        return importlib.machinery.ModuleSpec(fullname, self)

    def create_module(self, spec):
        if self._remaining > 0:
            self._remaining -= 1
            raise ConnectionRefusedError('PulseAudio daemon connection refused')
        return self._module

    def exec_module(self, module):
        return None


def _run_live_main(argv):
    stdout = io.StringIO()
    with mock.patch.object(sys, 'stdout', stdout), mock.patch.object(sys, 'stdin', None):
        code = live.main(argv)
    messages = [json.loads(line) for line in stdout.getvalue().splitlines() if line.strip()]
    return code, messages


class LiveAudioTests(unittest.TestCase):
    def test_bands_beat_lock_sections_drops_and_silence(self):
        # 22.05 kHz cannot carry 12-20 kHz air; 44.1 kHz reports non-zero air.
        for sr in (22050, 44100):
            buf = io.StringIO()
            service = live.LiveService(live.Emitter(buf), sample_rate=sr)
            signal = _tone(sr, 0.3, [1000.0, 15000.0], amp=0.5)
            for i in range(0, signal.size, live.HOP):
                service.push(signal[i:i + live.HOP])
            messages = [json.loads(line) for line in buf.getvalue().splitlines() if line.strip()]
            states = [m for m in messages if m['type'] == 'state']
            self.assertGreater(len(states), 0)
            analyzer_bands = service.analyzer.state().bands
            wire_bands = states[-1]['bands']
            self.assertGreater(analyzer_bands['mid'], 0.0)
            if sr == 22050:
                self.assertIsNone(analyzer_bands['air'])
                self.assertIsNone(wire_bands['air'])
            else:
                self.assertIsNotNone(analyzer_bands['air'])
                self.assertGreater(analyzer_bands['air'], 0.0)
                self.assertIsNotNone(wire_bands['air'])
                self.assertGreater(wire_bands['air'], 0.0)

        # Steady 120 BPM passage: locks tempo accurately with zero spurious drops or transitions.
        sr = 22050
        steady = StreamingAnalyzer(live.live_config(), sample_rate=sr)
        steady_audio = _beat_track(sr, 16.0, bpm=120.0, amp=0.5)
        steady_events = []
        for i in range(0, steady_audio.size, live.HOP):
            steady_events.extend(steady.push(steady_audio[i:i + live.HOP]))
        steady_state = steady.state()
        self.assertTrue(steady_state.locked)
        self.assertLessEqual(abs(steady_state.bpm - 120.0), 3.0)
        self.assertIsNotNone(steady.beat_position())
        self.assertGreater(sum(1 for e in steady_events if e.type == BEAT), 15)
        self.assertGreater(sum(1 for e in steady_events if e.type == BAR), 3)
        self.assertEqual([e for e in steady_events if e.type == DROP], [])
        self.assertEqual([e for e in steady_events if e.type == TRANSITION], [])

        # Musical progression: verse -> chorus -> breakdown -> buildup + drop -> silence.
        prog = StreamingAnalyzer(RealtimeConfig(), sample_rate=sr)
        verse = prog.push(_beat_track(sr, 5.0, bpm=120.0, amp=0.15))
        chorus = prog.push(_beat_track(sr, 8.0, bpm=120.0, amp=0.60))
        breakdown = prog.push(_beat_track(sr, 7.0, bpm=120.0, amp=0.10))
        buildup = prog.push(_beat_track(sr, 3.0, bpm=120.0, amp=0.10, end_amp=0.25))
        drop = prog.push(_beat_track(sr, 4.0, bpm=120.0, amp=0.65))
        silence = prog.push(np.zeros(int(1.2 * sr), dtype=np.float32))

        self.assertEqual([e for e in verse if e.type in (TRANSITION, DROP)], [])
        chorus_hi = [e for e in chorus if e.type == TRANSITION and (e.data or {}).get('to') == 'high']
        self.assertEqual(len(chorus_hi), 1)
        self.assertGreaterEqual(chorus_hi[0].t, 4.8)
        self.assertLessEqual(chorus_hi[0].t, 7.0)
        self.assertEqual([e for e in chorus if e.type == DROP], [])

        breakdown_lo = [e for e in breakdown if e.type == TRANSITION and (e.data or {}).get('to') == 'low']
        self.assertEqual(len(breakdown_lo), 1)
        self.assertGreaterEqual(breakdown_lo[0].t, 13.0)
        self.assertLessEqual(breakdown_lo[0].t, 17.0)
        self.assertEqual([e for e in breakdown + buildup if e.type == DROP], [])

        drops = [e for e in drop if e.type == DROP]
        self.assertEqual(len(drops), 1)
        self.assertGreaterEqual(drops[0].t, 22.8)
        self.assertLessEqual(drops[0].t, 24.5)

        silences = [e for e in silence if e.type == SILENCE]
        self.assertEqual(len(silences), 1)

    def test_quiet_track_after_loud_pause_exits_silence_promptly(self):
        sr = 22050
        # Short silent pause inside the loud-track history window: a quiet track (~7% of loud, well below 20% sound_share) exits SILENCE immediately.
        short_pause = StreamingAnalyzer(RealtimeConfig(), sample_rate=sr)
        short_pause.push(_beat_track(sr, 6.0, bpm=120.0, amp=0.70))
        pause_events = short_pause.push(np.zeros(int(1.0 * sr), dtype=np.float32))
        self.assertTrue(any(e.type == SILENCE for e in pause_events))

        resume_t = short_pause.time
        quiet_events = short_pause.push(_beat_track(sr, 2.0, bpm=120.0, amp=0.05))
        sound_events = [e for e in quiet_events if e.type == SOUND]
        self.assertEqual(len(sound_events), 1)
        self.assertLessEqual(sound_events[0].t - resume_t, 0.25)
        self.assertEqual([e for e in quiet_events if e.type == SILENCE], [])

        # Pause longer than quiet_after_sec (~3 s): _loud resets so the quiet track gets its own dynamics and drops.
        long_pause = StreamingAnalyzer(RealtimeConfig(), sample_rate=sr)
        long_pause.push(_beat_track(sr, 5.0, bpm=120.0, amp=0.15))
        long_pause.push(_beat_track(sr, 8.0, bpm=120.0, amp=0.65))
        self.assertIsNotNone(long_pause._loud)
        self.assertGreater(long_pause._loud, 0.05)

        long_silence = long_pause.push(np.zeros(int(3.5 * sr), dtype=np.float32))
        self.assertTrue(any(e.type == SILENCE for e in long_silence))
        self.assertIsNone(long_pause._loud)

        quiet_start = long_pause.time
        q_verse = long_pause.push(_beat_track(sr, 7.0, bpm=120.0, amp=0.05))
        q_sounds = [e for e in q_verse if e.type == SOUND]
        self.assertEqual(len(q_sounds), 1)
        self.assertLessEqual(q_sounds[0].t - quiet_start, 0.25)
        self.assertEqual([e for e in q_verse if e.type == SILENCE], [])

        q_chorus = long_pause.push(_beat_track(sr, 8.0, bpm=120.0, amp=0.15))
        q_breakdown = long_pause.push(_beat_track(sr, 7.0, bpm=120.0, amp=0.03))
        q_drop = long_pause.push(_beat_track(sr, 4.0, bpm=120.0, amp=0.16))
        self.assertTrue(any(e.type == TRANSITION and (e.data or {}).get('to') == 'high' for e in q_chorus))
        self.assertTrue(any(e.type == TRANSITION and (e.data or {}).get('to') == 'low' for e in q_breakdown))
        self.assertTrue(any(e.type == DROP for e in q_drop))

    def test_transient_backend_connection_refusal_retries_cleanly(self):
        # 1. Transient connection refusal while importing soundcard (PulseAudio socket down) retries, never fatal.
        fake_sc = _make_fake_soundcard(fail_open_times=0)
        finder = _FlakySoundcardFinder(fake_sc, fail_imports=1)
        saved_mod = sys.modules.pop('soundcard', None)
        sys.meta_path.insert(0, finder)
        try:
            code1, msgs1 = _run_live_main(['--source', 'loopback'])
            self.assertEqual(code1, 1)
            self.assertEqual(len(msgs1), 1)
            self.assertEqual(msgs1[0]['type'], 'error')
            self.assertIs(msgs1[0]['fatal'], False)
            self.assertIn('ConnectionRefusedError', msgs1[0]['message'])
            self.assertNotIn('no audio capture backend', msgs1[0]['message'])

            code2, msgs2 = _run_live_main(['--source', 'loopback'])
            self.assertEqual(code2, 0)
            self.assertTrue(any(m.get('type') == 'ready' and m.get('backend') == 'soundcard' for m in msgs2))
            states = [m for m in msgs2 if m.get('type') == 'state']
            self.assertGreater(len(states), 0)
            self.assertIsNone(states[-1]['bands']['air'])
        finally:
            sys.meta_path.remove(finder)
            sys.modules.pop('soundcard', None)
            if saved_mod is not None:
                sys.modules['soundcard'] = saved_mod

        # 2. Transient connection refusal while opening the capture device also reports retryable and recovers.
        flaky_open_sc = _make_fake_soundcard(fail_open_times=1)
        with mock.patch.object(live, '_soundcard', return_value=flaky_open_sc):
            code1, msgs1 = _run_live_main(['--source', 'loopback'])
            self.assertEqual(code1, 1)
            self.assertEqual(msgs1[0]['type'], 'error')
            self.assertIs(msgs1[0]['fatal'], False)
            self.assertIn('ConnectionRefusedError', msgs1[0]['message'])

            code2, msgs2 = _run_live_main(['--source', 'loopback'])
            self.assertEqual(code2, 0)
            self.assertTrue(any(m.get('type') == 'ready' and m.get('backend') == 'soundcard' for m in msgs2))
            self.assertTrue(any(m.get('type') == 'state' for m in msgs2))

        # 3. Genuine missing native libraries still report fatal=True with exit code 2.
        with mock.patch.object(live, '_soundcard', return_value=None), \
                mock.patch.object(live, '_sounddevice', return_value=None):
            code_missing, msgs_missing = _run_live_main(['--source', 'loopback'])
            self.assertEqual(code_missing, 2)
            self.assertEqual(msgs_missing[0]['type'], 'error')
            self.assertIs(msgs_missing[0]['fatal'], True)
            self.assertIn('no audio capture backend', msgs_missing[0]['message'])


if __name__ == '__main__':
    unittest.main()
