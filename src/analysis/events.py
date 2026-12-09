"""The live input's events: the vocabulary the server reads; its live director answers seven (src/show/live-director.ts)."""

from dataclasses import dataclass


BEAT = 'BEAT'
BAR = 'BAR'
DROP = 'DROP'
BUILDUP = 'BUILDUP'
ENERGY_SPIKE = 'ENERGY_SPIKE'
BASS_HIT = 'BASS_HIT'
SILENCE = 'SILENCE'
SOUND = 'SOUND'
TRANSITION = 'TRANSITION'

TYPES = (BEAT, BAR, DROP, BUILDUP, ENERGY_SPIKE, BASS_HIT, SILENCE, SOUND, TRANSITION)


# Every event has the same fields, so the server reads a type it does not know like any other.
@dataclass
class Event:
    t: float
    type: str
    confidence: float = 1.0
    intensity: float = 0.5
    duration: float = 0.0
    data: dict = None

    def to_dict(self):
        out = {
            't': round(float(self.t), 3),
            'type': self.type,
            'confidence': round(float(self.confidence), 3),
            'intensity': round(float(self.intensity), 3),
            'duration': round(float(self.duration), 3),
        }
        if self.data:
            out['data'] = self.data
        return out
