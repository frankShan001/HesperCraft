import unittest

from soak.audit import execution_entries


class ExecutionAuditTests(unittest.TestCase):
    def test_stage_updates_are_one_execution(self):
        self.assertEqual(execution_entries([
            {'state': 'queued'}, {'state': 'running', 'stage': 'preparing'},
            {'state': 'running', 'stage': 'discussing'}, {'state': 'succeeded'}]), 1)

    def test_reentering_running_is_a_second_execution(self):
        self.assertEqual(execution_entries([
            {'state': 'queued'}, {'state': 'running'}, {'state': 'interrupted'},
            {'state': 'queued'}, {'state': 'running'}, {'state': 'succeeded'}]), 2)
        self.assertEqual(execution_entries([{'state': 'queued'}, {'state': 'failed'}]), 0)
