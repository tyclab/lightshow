"""What a test that needs a missing package ends as (tests/python/support.py)."""

import io
import unittest

from support import needs


def outcome(decorator, on_class):
    class Case(unittest.TestCase):
        def test_it(self):
            pass
    if on_class:
        Case = decorator(Case)
    else:
        Case.test_it = decorator(Case.test_it)
    result = unittest.TextTestRunner(stream=io.StringIO()).run(unittest.defaultTestLoader.loadTestsFromTestCase(Case))
    return result.testsRun, len(result.skipped), len(result.failures), result.wasSuccessful()


class MissingPackage(unittest.TestCase):
    def test_with_the_package_the_test_runs(self):
        for on_class in (True, False):
            self.assertEqual(outcome(needs(True, 'x is not installed', required=True), on_class), (1, 0, 0, True))

    def test_without_it_a_developer_run_skips_and_says_so(self):
        for on_class in (True, False):
            self.assertEqual(outcome(needs(False, 'x is not installed', required=False), on_class), (1, 1, 0, True))

    def test_without_it_a_required_run_fails(self):
        for on_class in (True, False):
            self.assertEqual(outcome(needs(False, 'x is not installed', required=True), on_class), (1, 0, 1, False))


if __name__ == '__main__':
    unittest.main()
