"""Audit a completed isolated reliability run without changing its raw records."""
import argparse
from collections import Counter
import json
from pathlib import Path

from tests.integration.support import ROOT


def execution_entries(events):
    """Stage updates during one execution do not represent another execution."""
    return sum(event['state'] == 'running' and
               (index == 0 or events[index - 1]['state'] != 'running')
               for index, event in enumerate(events))


def audit(directory):
    status = json.loads((directory/'status.json').read_text(encoding='utf-8-sig'))
    if status['status'] == 'running': raise RuntimeError('E_SOAK_AUDIT_STILL_RUNNING')
    data = json.loads((directory/'.private/tasks/tasks.json').read_text(encoding='utf-8'))
    records = [json.loads(line) for line in (directory/'events.jsonl').read_text(encoding='utf-8').splitlines()]
    tasks = data['tasks']; requests = [task['requestId'] for task in tasks]
    numbers = sorted(int(value.removeprefix('soak-')) for value in requests)
    states = Counter(task['state'] for task in tasks)
    sequences = sorted(event['seq'] for task in tasks for event in task['events'])
    failures = [record for record in records if record['event']=='failure']
    last_planned=None;near_planned=0
    for record in records:
        if record['event']=='planned_inflight_crash':last_planned=record['elapsedSeconds']
        if record['event']=='failure' and last_planned is not None and 0<=record['elapsedSeconds']-last_planned<=20:
            near_planned+=1
    log = (directory/'.private/process.log').read_text(encoding='utf-8',errors='replace')
    calls = sum('"event":"fixture_call"' in line for line in log.splitlines())
    running_counts = [execution_entries(task['events']) for task in tasks]
    result = {
        'rawStatus':status['status'],'elapsedSeconds':status['elapsedSeconds'],
        'durationTargetSeconds':status['targetSeconds'],'acceptedTasks':len(tasks),
        'states':dict(states),'rawFailureEvents':len(failures),
        'failuresWithin20SecondsOfPlannedCrash':near_planned,
        'failureKinds':dict(Counter(record.get('phase',record.get('errorType',record.get('code','unknown'))) for record in failures)),
        'uniqueRequestIds':len(set(requests))==len(tasks),
        'uniqueTaskIds':len({task['taskId'] for task in tasks})==len(tasks),
        'noAcceptedRequestGaps':numbers==list(range(1,len(tasks)+1)),
        'allEventsContiguous':sequences==list(range(1,data['seq']+1)),
        'allTasksTerminal':all(task['state'] in ('succeeded','interrupted','failed') for task in tasks),
        'echoTasksRecordedRunningAtMostOnce':all(count<=1 for count in running_counts),
        'fixtureProviderCalls':calls,
        'fixtureCallsMatchRunningTransitions':calls==sum(running_counts),
        'fixtureCallsDoNotExceedRunningTransitions':calls<=sum(running_counts),
        'coverage':'isolated Echo fixture only; no real generation, build or installation',
        'rawRecordsPreserved':True,
    }
    checks = ['uniqueRequestIds','uniqueTaskIds','noAcceptedRequestGaps','allEventsContiguous',
              'allTasksTerminal','echoTasksRecordedRunningAtMostOnce','fixtureCallsDoNotExceedRunningTransitions']
    result['durabilityAudit']='passed' if all(result[key] for key in checks) else 'failed'
    return result


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory',type=Path)
    args=parser.parse_args();directory=args.directory.resolve()
    if not directory.is_relative_to((ROOT/'local/soak').resolve()):raise SystemExit('E_SOAK_AUDIT_SCOPE')
    result=audit(directory)
    (directory/'audit.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8')
    print(json.dumps(result))
    if result['durabilityAudit']!='passed':raise SystemExit(1)


if __name__=='__main__':main()
