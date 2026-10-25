#!/usr/bin/env python3
import json
import os
import sys

root = os.path.dirname(os.path.abspath(__file__))
session = sys.argv[sys.argv.index('--session') + 1] if '--session' in sys.argv else None
for line in sys.stdin:
    command = json.loads(line)
    with open(os.path.join(root, 'commands'), 'a') as log:
        log.write(json.dumps(command) + '\n')
    kind = command['type']
    message = command.get('message', '')
    rejection = os.path.join(root, 'rejectResult')
    if 'Harness coordination result' in message and os.path.exists(rejection):
        os.remove(rejection)
        print(json.dumps({'id': command['id'], 'type': 'response', 'command': kind, 'success': False, 'error': 'Prompt rate limit exceeded'}), flush=True)
        continue
    if 'Harness coordination result' in message:
        with open(os.path.join(root, 'accepted_results'), 'a') as log:
            log.write(json.dumps(command) + '\n')
    data = {'model': None, 'isStreaming': False, 'isCompacting': False, 'sessionFile': session, 'sessionId': 'fake'} if kind == 'get_state' else {'messages': []} if kind == 'get_messages' else {'commands': []}
    if 'HANDLED' in message:
        data = {'disposition': 'handled'}
    print(json.dumps({'id': command['id'], 'type': 'response', 'command': kind, 'success': True, 'data': data}), flush=True)
    if kind == 'reply':
        print(json.dumps({'type': 'message_end', 'message': {'role': 'assistant', 'content': message, 'stopReason': 'stop'}}), flush=True)
        continue
    if kind == 'settle':
        print(json.dumps({'type': 'agent_settled'}), flush=True)
        continue
    if kind not in ['prompt', 'follow_up'] or 'HANDLED' in message:
        continue
    print(json.dumps({'type': 'agent_start'}), flush=True)
    if message == 'hold' or 'KEEP_RUNNING' in message:
        continue
    if 'NO_OUTPUT' not in message:
        print(json.dumps({'type': 'message_end', 'message': {'role': 'assistant', 'content': [{'type': 'text', 'text': 'specialist answer'}], 'stopReason': 'error' if 'PROVIDER_ERROR' in message else 'stop'}}), flush=True)
    print(json.dumps({'type': 'agent_end'}), flush=True)
    print(json.dumps({'type': 'agent_settled'}), flush=True)
