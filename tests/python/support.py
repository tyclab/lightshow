"""Shared scaffolding for the live input's tests."""

import functools
import os
import sys
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / 'src'))
sys.path.insert(0, str(Path(__file__).resolve().parent))


def _importable(name):
    import importlib.util
    try:
        return importlib.util.find_spec(name) is not None
    except Exception:
        return False


HAS_NUMPY = _importable('numpy')
HAS_LIBROSA = _importable('librosa')
HAS_SOUNDFILE = _importable('soundfile')
HAS_AUDIO = HAS_NUMPY and HAS_LIBROSA and HAS_SOUNDFILE

# GitHub Actions sets CI=true. There the suite is a required check and its job
# installs every package, so a test that would skip for a missing package fails.
REQUIRED = os.environ.get('CI', '').lower() == 'true'


def needs(available, reason, required=REQUIRED):
    """Run the test or class when its packages are there; without them skip it, or fail it where the suite is required."""
    if available:
        return lambda test: test
    if not required:
        return unittest.skip(reason)

    def decorate(test):
        def fail(self, *_args, **_kwargs):
            self.fail(f'{reason}, and this run requires it (CI=true)')
        if isinstance(test, type):
            test.setUp = fail
            return test
        return functools.wraps(test)(fail)
    return decorate


needs_numpy = needs(HAS_NUMPY, 'numpy is not installed')
needs_audio = needs(HAS_AUDIO, 'librosa/soundfile are not installed')
