"""
Live mode.

The live analyser cannot be judged by the offline one's standards — it has no
future to look at — but it does have to produce the same event vocabulary, hold
a beat grid once it finds one, and never wedge on degenerate input.

The tests drive it with a synthetic buffer rather than an audio device, so they
run at about fifty times real time and assert on the events rather than on the
wall clock.
"""

import unittest

import synth
from support import needs_numpy


def run(track, block=2048, config=None):
    from analysis.realtime import StreamingAnalyzer
    analyzer = StreamingAnalyzer(config, sample_rate=track.sr)
    events = []
    for start in range(0, len(track.samples), block):
        events.extend(analyzer.push(track.samples[start:start + block]))
    return analyzer, events


@needs_numpy
class Tracking(unittest.TestCase):
    def test_the_tempo_is_found_and_held(self):
        for bpm in (100, 128, 140):
            with self.subTest(bpm=bpm):
                analyzer, _events = run(synth.four_on_the_floor(bpm=bpm, bars=32))
                self.assertAlmostEqual(analyzer.state().bpm, bpm, delta=4.0)
                self.assertTrue(analyzer.state().locked)

    def test_the_beat_grid_is_centred_on_the_real_beats(self):
        """Live tracking spreads more than offline — there is no lookahead to
        correct a slip with — so the assertion is on the bias, not the spread.
        A biased grid is a show that is late on every cue; a noisy one is a show
        that is occasionally early and occasionally late."""
        import numpy as np
        track = synth.four_on_the_floor(bpm=128, bars=32)
        _analyzer, events = run(track)
        beats = np.array([e.t for e in events if e.type == 'BEAT' and e.t > 12])
        self.assertGreater(beats.size, 20)
        truth = np.asarray(track.beats)
        signed = [b - truth[np.argmin(np.abs(truth - b))] for b in beats]
        self.assertLess(abs(float(np.median(signed))), 0.040)

    def test_an_octave_flip_during_a_breakdown_does_not_move_the_grid(self):
        """When the kick drops out the estimator legitimately reports half
        tempo. Averaging 174 with 87 lands on 130 — a tempo the track has never
        played."""
        analyzer, _events = run(synth.four_on_the_floor(bpm=174, bars=32))
        self.assertAlmostEqual(analyzer.state().bpm, 174, delta=6.0)

    def test_bars_are_counted_off_the_beats(self):
        _analyzer, events = run(synth.four_on_the_floor(bars=24))
        beats = len([e for e in events if e.type == 'BEAT'])
        bars = len([e for e in events if e.type == 'BAR'])
        self.assertGreater(bars, 0)
        self.assertAlmostEqual(bars, beats / 4, delta=2)


@needs_numpy
class Vocabulary(unittest.TestCase):
    def test_live_events_carry_the_same_fields_as_offline_ones(self):
        from analysis import events as events_module
        _analyzer, events = run(synth.four_on_the_floor(bars=16))
        self.assertTrue(events)
        for event in events:
            self.assertIn(event.type, events_module.TYPES)
            self.assertGreaterEqual(event.confidence, 0.0)
            self.assertLessEqual(event.confidence, 1.0)
            self.assertGreaterEqual(event.t, 0.0)

    def test_live_drops_are_marked_unconfirmed(self):
        """Offline a drop is confirmed by four seconds of sustain. Live there is
        no what-follows, so the confidence is lower and the flag says why — the
        show engine is expected to spend a smaller gesture on it."""
        _analyzer, events = run(synth.four_on_the_floor(bars=32))
        drops = [e for e in events if e.type == 'DROP']
        self.assertTrue(drops, 'this track has a drop for the live analyser to mark')
        for drop in drops:
            self.assertTrue(drop.data.get('unconfirmed'))
            self.assertLess(drop.confidence, 0.7)

    def test_events_arrive_in_time_order(self):
        _analyzer, events = run(synth.four_on_the_floor(bars=16))
        times = [e.t for e in events]
        self.assertEqual(times, sorted(times))


@needs_numpy
class Robustness(unittest.TestCase):
    def test_input_that_is_silent_from_the_start_produces_no_beats_and_no_lock(self):
        analyzer, events = run(synth.silence(6.0))
        self.assertFalse([e for e in events if e.type == 'BEAT'])
        self.assertFalse(analyzer.state().locked)

    def test_music_that_stops_produces_one_silence_event_from_where_it_stopped(self):
        """Silence is heard against the music before it, so it takes music to
        fall silent from: the event is timed at the first silent frame."""
        track = synth.arrangement([('loud', 8, synth.LOUD), ('rest', 2, synth.REST)])
        _analyzer, events = run(track)
        silences = [e for e in events if e.type == 'SILENCE']
        self.assertEqual(len(silences), 1)
        self.assertAlmostEqual(silences[0].t, track.sections[1]['start'], delta=1024 / float(synth.SR))

    def test_white_noise_does_not_produce_a_confident_grid(self):
        """Anything periodic enough to lock onto in noise is the detector
        fooling itself, and a show locked to nothing is worse than no show."""
        analyzer, events = run(synth.noise(10.0))
        beats = [e for e in events if e.type == 'BEAT']
        self.assertTrue(all(e.confidence <= 0.8 for e in beats))

    def test_any_block_size_works(self):
        """The caller owns the audio device; the analyser must not care what it
        hands over."""
        for block in (256, 1024, 5000):
            with self.subTest(block=block):
                analyzer, events = run(
                    synth.four_on_the_floor(bars=16), block=block)
                self.assertTrue([e for e in events if e.type == 'BEAT'])
                self.assertGreater(analyzer.state().bpm, 0)

    def test_an_empty_push_is_harmless(self):
        import numpy as np
        from analysis.realtime import StreamingAnalyzer
        analyzer = StreamingAnalyzer()
        self.assertEqual(analyzer.push(np.zeros(0)), [])
        self.assertEqual(analyzer.state().t, 0.0)

    def test_reset_returns_the_analyser_to_its_starting_state(self):
        analyzer, _events = run(synth.four_on_the_floor(bars=16))
        analyzer.reset()
        self.assertEqual(analyzer.state().bpm, 0)
        self.assertEqual(analyzer.state().t, 0.0)


_HEARD = {}


def hear(name, track):
    """`track` through the analyser as the live service sets it up, once per name: these tracks run for minutes."""
    if name not in _HEARD:
        from analysis.live import live_config
        _HEARD[name] = run(track, block=256, config=live_config())[1]
    return _HEARD[name]


def called(events, *kinds):
    return [e for e in events if e.type in kinds]


@needs_numpy
class Sections(unittest.TestCase):
    """
    Section changes and drops, against tracks whose sections are written down.

    A change is asserted where two sections differ by 6 dB or more; a build is
    a ramp, not a step, and is no section change here.
    """

    def setUp(self):
        from analysis.config import RealtimeConfig
        # A change is heard before the seconds it is judged on have turned over.
        self.recent = RealtimeConfig().section_recent_sec
        self.landing = RealtimeConfig().landing_sec

    def test_a_drop_is_called_at_each_drop_and_nowhere_else(self):
        for bpm in (100, 128, 174):
            with self.subTest(bpm=bpm):
                track = synth.dance(bpm)
                drops = called(hear(f'dance-{bpm}', track), 'DROP')
                self.assertEqual(len(drops), len(track.drops), [round(e.t, 1) for e in drops])
                for drop, real in zip(drops, track.drops):
                    self.assertGreaterEqual(drop.t, real['t'])
                    self.assertLess(drop.t - real['t'], self.recent)

    def test_each_step_between_sections_is_one_transition(self):
        for bpm in (100, 128):
            with self.subTest(bpm=bpm):
                track = synth.dance(bpm)
                transitions = called(hear(f'dance-{bpm}', track), 'TRANSITION')
                steps = [(s['start'], to) for s, to in zip(track.sections, '-^--v^--v') if to != '-']
                self.assertEqual([e.data['to'] for e in transitions],
                                 ['high' if to == '^' else 'low' for _t, to in steps])
                for event, (start, _to) in zip(transitions, steps):
                    self.assertGreaterEqual(event.t, start)
                    self.assertLess(event.t - start, self.recent)

    def test_an_even_track_has_no_drop_and_no_section_change(self):
        self.assertEqual(called(hear('even', synth.even()), 'DROP', 'TRANSITION'), [])

    def test_nothing_is_called_in_a_pause_and_the_music_after_it_starts_over(self):
        """Digital silence is not a passage, and after it nothing is loud yet: a
        track that starts at full level is no drop."""
        import numpy as np
        before, after = synth.dance(128), synth.even(bars=16)
        pause = np.zeros(25 * synth.SR, dtype=np.float32)
        track = synth.Track(np.concatenate([before.samples, pause, after.samples]), synth.SR, 0.0, [], [], [])
        late = [e for e in called(hear('pause', track), 'DROP', 'TRANSITION') if e.t >= before.duration]
        self.assertEqual(late, [])

    def test_the_first_rise_is_a_section_change_and_a_return_that_loud_is_a_drop(self):
        """A bar's rest, then the music back at the level it had: the drop is
        called as soon as the half second it lands in is heard."""
        track = synth.arrangement([('intro', 8, synth.QUIET), ('loud', 8, synth.LOUD),
                                   ('rest', 1, synth.REST), ('drop', 8, synth.LOUD)])
        events = called(hear('rest-loud', track), 'DROP', 'TRANSITION')
        self.assertEqual([(e.type, e.data.get('to')) for e in events], [('TRANSITION', 'high'), ('DROP', None)])
        back = track.drops[0]['t']
        frame = 1024 / float(synth.SR)
        self.assertGreater(events[1].t, back - frame)
        self.assertLess(events[1].t - back, self.landing + frame)

    def test_a_quiet_return_from_a_rest_is_not_a_drop(self):
        track = synth.arrangement([('intro', 8, synth.QUIET), ('loud', 8, synth.LOUD),
                                   ('rest', 1, synth.REST), ('intro', 8, synth.QUIET)])
        events = called(hear('rest-quiet', track), 'DROP', 'TRANSITION')
        self.assertEqual([(e.type, e.data.get('to')) for e in events], [('TRANSITION', 'high')])

    def test_a_hush_that_is_not_digital_silence_keeps_what_loud_was(self):
        """Four bars far under the music but above the floor are a break
        inside it, however long: what comes back that loud is a drop."""
        hush = dict(kick=False, snare=False, hats=False, bass=0.004)
        track = synth.arrangement([('intro', 8, synth.QUIET), ('loud', 8, synth.LOUD),
                                   ('hush', 4, hush), ('drop', 8, synth.LOUD)])
        events = called(hear('hush', track), 'DROP', 'TRANSITION')
        self.assertEqual([e.type for e in events], ['TRANSITION', 'DROP'])
        self.assertLess(events[1].t - track.drops[0]['t'], self.landing + 1024 / float(synth.SR))

    def test_a_pause_longer_than_a_rest_forgets_what_loud_was(self):
        """After a bar's rest the second loud entry is measured against the
        first and is a drop; after two bars, longer than any rest within a
        track, the music has started over and it is a section change."""
        for bars, second in ((1, 'DROP'), (2, 'TRANSITION')):
            with self.subTest(rest_bars=bars):
                track = synth.arrangement([('intro', 8, synth.QUIET), ('loud', 8, synth.LOUD),
                                           ('rest', bars, synth.REST),
                                           ('intro', 8, synth.QUIET), ('loud', 8, synth.LOUD)])
                events = called(hear(f'rest-{bars}', track), 'DROP', 'TRANSITION')
                self.assertEqual([e.type for e in events], ['TRANSITION', second])


@needs_numpy
class Silence(unittest.TestCase):
    """SILENCE when the music stops and SOUND when it is back, in turn: the show is dark between the two."""

    LOUD_SEC = 15.0

    def told(self, name, *parts):
        import numpy as np
        samples = np.concatenate([np.asarray(part, dtype=np.float32) for part in parts])
        track = synth.Track(samples, synth.SR, 0.0, [], [], [])
        return called(hear(name, track), 'SILENCE', 'SOUND')

    def setUp(self):
        import numpy as np
        self.loud = synth.even(bars=8).samples
        self.next = self.loud[:len(self.loud) // 2]
        self.gap = lambda seconds: np.zeros(int(seconds * synth.SR), dtype=np.float32)
        self.frame = 1024 / float(synth.SR)
        self.assertEqual(len(self.loud) / synth.SR, self.LOUD_SEC)

    def assertAt(self, event, kind, second, within=0.1):
        self.assertEqual(event.type, kind)
        self.assertGreater(event.t, second - self.frame, f'{kind} at {event.t}')
        self.assertLess(event.t, second + within, f'{kind} at {event.t}')

    def test_a_far_quieter_track_is_back_at_its_first_sound(self):
        """After a pause of digital silence, long or short, the next track is sound however quiet it is against the last."""
        events = self.told('quieter-tracks', self.loud, self.gap(5.0), self.next * 0.08, self.gap(1.0), self.next * 0.02)
        second = self.LOUD_SEC + 5.0 + len(self.next) / synth.SR
        self.assertEqual([e.type for e in events], ['SILENCE', 'SOUND', 'SILENCE', 'SOUND'])
        self.assertAt(events[0], 'SILENCE', self.LOUD_SEC)
        self.assertAt(events[1], 'SOUND', self.LOUD_SEC + 5.0)
        self.assertAt(events[2], 'SILENCE', second)
        self.assertAt(events[3], 'SOUND', second + 1.0)

    def test_hiss_in_a_pause_is_not_sound(self):
        """Steady hiss is what the pause holds, at the floor of digital silence or far over it: the music ends the pause."""
        for level in (0.001, 0.01, 0.05):
            with self.subTest(hiss=level):
                hiss = synth.noise(20.0).samples * level
                events = self.told(f'hiss-{level}', self.loud, hiss, self.next)
                self.assertEqual([e.type for e in events], ['SILENCE', 'SOUND'])
                self.assertAt(events[1], 'SOUND', self.LOUD_SEC + 20.0)

    def test_a_quiet_track_over_hiss_is_sound(self):
        import numpy as np
        hiss = synth.noise(30.0).samples * 0.001
        quiet = self.next * 0.08 + hiss[:len(self.next)]
        events = self.told('quiet-over-hiss', self.loud, hiss[:int(6.0 * synth.SR)], quiet)
        self.assertEqual([e.type for e in events], ['SILENCE', 'SOUND'])
        self.assertAt(events[1], 'SOUND', self.LOUD_SEC + 6.0)

    def test_a_click_in_a_long_pause_is_silence_again(self):
        """Once the last seconds hold only the pause, no loud level is left to fall under: digital silence after a sound is silence."""
        click = synth.kick() * 0.5
        events = self.told('click', self.loud, self.gap(15.0), click, self.gap(15.0), self.next)
        at = self.LOUD_SEC + 15.0
        self.assertEqual([e.type for e in events], ['SILENCE', 'SOUND', 'SILENCE', 'SOUND'])
        self.assertAt(events[1], 'SOUND', at)
        self.assertAt(events[2], 'SILENCE', at + len(click) / synth.SR, within=0.2)
        self.assertAt(events[3], 'SOUND', at + len(click) / synth.SR + 15.0)

    def test_a_soft_passage_with_no_pause_before_it_is_back_once_it_is_the_music(self):
        """Under a twentieth of the last track with no gap it is first a silence; when the last seconds hold it alone, it is the music."""
        from analysis.config import RealtimeConfig
        events = self.told('soft-no-gap', self.loud, synth.four_on_the_floor(bars=8).samples * 0.03)
        self.assertEqual([e.type for e in events], ['SILENCE', 'SOUND'])
        self.assertGreater(events[1].t, self.LOUD_SEC + 1.0)
        self.assertLess(events[1].t, self.LOUD_SEC + RealtimeConfig().history_sec)

    def test_a_passage_between_the_two_shares_keeps_the_dark(self):
        """Called under a twentieth of the loud level, a silence ends at a fifth of it: a tenth is neither."""
        steps = [self.loud, self.loud[:2 * synth.SR] * 0.03, self.loud[:4 * synth.SR] * 0.1, self.loud[:4 * synth.SR] * 0.3]
        events = self.told('between-the-shares', *steps)
        self.assertEqual([e.type for e in events], ['SILENCE', 'SOUND'])
        self.assertAt(events[1], 'SOUND', self.LOUD_SEC + 2.0 + 4.0)

    def test_a_rest_in_the_music_is_dark_and_the_return_is_sound_before_its_drop(self):
        track = synth.arrangement([('intro', 8, synth.QUIET), ('loud', 8, synth.LOUD),
                                   ('rest', 1, synth.REST), ('drop', 8, synth.LOUD)])
        events = called(hear('rest-loud', track), 'SILENCE', 'SOUND', 'DROP')
        self.assertEqual([e.type for e in events], ['SILENCE', 'SOUND', 'DROP'])
        self.assertAt(events[1], 'SOUND', track.drops[0]['t'])

    def test_a_hush_stays_dark_until_the_music_is_back(self):
        """Four bars far under the music, with notes of their own, do not reach a fifth of it."""
        hush = dict(kick=False, snare=False, hats=False, bass=0.004)
        track = synth.arrangement([('intro', 8, synth.QUIET), ('loud', 8, synth.LOUD),
                                   ('hush', 4, hush), ('drop', 8, synth.LOUD)])
        events = called(hear('hush', track), 'SILENCE', 'SOUND')
        self.assertEqual([e.type for e in events], ['SILENCE', 'SOUND'])
        self.assertAt(events[1], 'SOUND', track.drops[0]['t'])

    def test_music_without_a_pause_and_silence_from_the_start_tell_nothing(self):
        self.assertEqual(called(hear('even', synth.even()), 'SILENCE', 'SOUND'), [])
        self.assertEqual(called(hear('silence', synth.silence(6.0)), 'SILENCE', 'SOUND'), [])


@needs_numpy
class Bands(unittest.TestCase):
    def test_a_band_the_sample_rate_cannot_carry_reads_none(self):
        """At 22.05 kHz nothing above 11 kHz is heard: `air`, 12-20 kHz, is not
        a band at level zero, and the reader falls back on another."""
        analyzer, _events = run(synth.noise(2.0))
        bands = analyzer.state().bands
        self.assertIsNone(bands['air'])
        self.assertEqual([name for name, level in bands.items() if level is not None and level > 0],
                         ['sub', 'bass', 'lowmid', 'mid', 'presence', 'high'])

    def test_air_is_read_at_a_rate_that_carries_it(self):
        from analysis.realtime import StreamingAnalyzer
        analyzer = StreamingAnalyzer(sample_rate=48000)
        analyzer.push(synth.tone(15000.0, 1.0, sr=48000, harmonics=1))
        bands = analyzer.state().bands
        self.assertGreater(bands['air'], 10 * bands['high'])


@needs_numpy
class OctaveFolding(unittest.TestCase):
    def test_a_half_tempo_reading_folds_back_onto_the_running_grid(self):
        from analysis.realtime import _fold_octave
        self.assertAlmostEqual(_fold_octave(87.0, 174.0), 174.0)
        self.assertAlmostEqual(_fold_octave(348.0, 174.0), 174.0)

    def test_a_genuine_tempo_change_is_followed_not_folded(self):
        """A DJ mixing into a slower record is not an octave flip."""
        from analysis.realtime import _fold_octave
        self.assertAlmostEqual(_fold_octave(100.0, 174.0), 100.0)

    def test_no_reference_means_no_folding(self):
        from analysis.realtime import _fold_octave
        self.assertAlmostEqual(_fold_octave(174.0, 0.0), 174.0)


if __name__ == '__main__':
    unittest.main()
