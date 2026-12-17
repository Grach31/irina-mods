"""Run against the disposable moderation-sql container only, after select-cards.sql."""
import json
import re
import subprocess
import sys
import time
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor

container = sys.argv[1]
assert re.fullmatch(r'editorial-moderation-test|[a-f0-9]{64}', container)
psql = ['docker', 'exec', '-i', container, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1',
        '-h', '127.0.0.1', '-U', 'postgres', '-d', 'postgres']
owner = '9983fe8e-9a69-4ed5-b8ec-f8e056c2f280'
node = '3f304e3a-fd13-4de8-aefa-5993ee654f18'
ledger = 'public.myspace_editorial_publications'


def sql(stmt, conflict=False):
    p = subprocess.run(psql, input='\\set VERBOSITY verbose\n' + stmt, capture_output=True,
                       encoding='utf8', timeout=30)
    if conflict:
        assert p.returncode and 'PT409' in p.stderr, (p.stdout, p.stderr)
    else:
        assert not p.returncode, p.stderr
    return p.stdout.strip()


def session(name):
    claims = dict(role='authenticated', sub=owner, is_anonymous=False, exp=4102444800, session_id=name)
    return f"set role authenticated; set request.jwt.claims='{json.dumps(claims)}';"


def command(n, action, device='A', revision=0):
    key = f'{n:032d}'
    fp = fingerprints[key]
    if action == 'reject':
        return f"set role service_role; select public.ms_ep_reject('select','{key}-0','{fp}',false);"
    if action == 'claim':
        return f"set role service_role; select public.ms_select_claim('{key}-0',repeat('c',64),'{owner}');"
    if action == 'insert':
        return session(device) + f"""insert into fashion_select.copy_revision
            (packet_id,position_no,revision,fingerprint,title,body)
            values ('{key}',0,1,'{fp}','Direct','Copy');"""
    q = dict(uid='myspace', node=node, namespace='select-private', side='p', op=action)
    if action != 'history':
        q.update(id=key, index=0, fingerprint=fp)
    if action == 'edit':
        q.update(title='Edited', body='Private copy', revision=revision)
    return session(device) + f"select public.select_facts_v2('{json.dumps(q)}')->'value';"


def race(n, first, *waiting):
    # Hold the first transaction open until the other backend(s) actually block.
    with subprocess.Popen(psql, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          encoding='utf8') as tx, ThreadPoolExecutor(2) as pool:
        print("begin; set local idle_in_transaction_session_timeout='25s';",
              command(n, first), file=tx.stdin, flush=True)
        winner = json.loads(tx.stdout.readline())
        pending = []
        try:
            for op in waiting:
                conflict = op in ('edit', 'insert')
                pending.append(pool.submit(sql, "set application_name='qa_wait'; " +
                                           command(n, op, 'B'), conflict))
            deadline = time.monotonic() + 12
            while sql("select count(*) from pg_stat_activity where application_name='qa_wait' "
                      "and cardinality(pg_blocking_pids(pid))>0;") != str(len(waiting)):
                assert not any(p.done() for p in pending) and time.monotonic() < deadline, (first, waiting)
                time.sleep(.05)
        finally:
            print('commit;', file=tx.stdin, flush=True)
            tx.stdin.close()
        assert tx.wait(timeout=10) == 0
        results = [p.result() for p in pending]
    print('PASS serialized', n, first, 'before', *waiting)
    return [winner, *(json.loads(r) if r else None for r in results)]


fingerprints = dict(line.split('|') for line in sql(
    'select packet_id,fingerprint from fashion_select.card;').splitlines())
assert len(fingerprints) == 10
history = sql(command(1, 'history'))
assert len(json.loads(history)['groups']) == 10
assert json.loads(sql(command(1, 'copy')))['revision'] == 0
assert json.loads(sql(command(1, 'reject', 'B'))) == {'status': 'rejected'}
sql(command(1, 'edit'), conflict=True)
sql(command(1, 'insert'), conflict=True)
assert json.loads(sql(command(1, 'copy', 'B')))['revision'] == 0
print('PASS stale RPC and direct INSERT both refused with PT409, original copy readable')

decision, _, claim = race(2, 'reject', 'edit', 'claim')
assert decision['status'] == 'rejected' and claim['error'] == 'already_claimed'
copy, decision = race(3, 'edit', 'reject')
assert copy['revision'] == 1 and decision['status'] == 'rejected'
sql(command(3, 'edit', revision=1), conflict=True)
assert json.loads(sql(command(3, 'copy', 'B'))) == copy
claim, _, decision = race(4, 'claim', 'edit', 'reject')
assert decision == {'status': 'publishing', 'error': 'rejection_not_available'}
checkpoint = f"""set role service_role; select public.ms_ep_checkpoint('select','{4:032d}-0',
    '{claim["attempt_id"]}',0,'[123]');"""
for _ in range(2):
    assert json.loads(sql(checkpoint))['message_ids'] == [123]
assert json.loads(sql(command(4, 'reject')))['status'] == 'published'
assert json.loads(sql(command(4, 'claim')))['error'] == 'already_claimed'
sql(command(4, 'edit'), conflict=True)
assert race(5, 'edit', 'edit')[0]['revision'] == 1
assert race(6, 'reject', 'insert')[0]['status'] == 'rejected'
assert race(7, 'claim', 'claim')[1]['error'] == 'already_claimed'
assert race(8, 'reject', 'reject') == [{'status': 'rejected'}] * 2
for n, status in [(9, 'uncertain'), (10, 'failed')]:
    attempt = json.loads(sql(command(n, 'claim')))['attempt_id']
    assert sql(f"set role service_role; select public.ms_ep_fail('select','{n:032d}-0',"
               f"'{attempt}','{status}','test');") == 't'
    assert json.loads(sql(command(n, 'reject')))['status'] == status
    assert json.loads(sql(command(n, 'claim')))['error'] == 'already_claimed'
    sql(command(n, 'edit'), conflict=True)

assert history == sql(command(1, 'history', 'B'))
sql(f"""do $$ begin
 assert (select count(*) from fashion_select.card)=10;
 assert (select count(*) from fashion_select.copy_revision)=2;
 assert (select array_agg(source_id order by source_id) from {ledger} where status='rejected')
   =array['{1:032d}-0','{2:032d}-0','{3:032d}-0','{6:032d}-0','{8:032d}-0'];
 assert (select count(*) from public.qa_before)=1;
 assert not exists(table public.qa_before except table {ledger});
 assert (select message_ids from {ledger} where source_id='{4:032d}-0')='[123]'::jsonb;
 assert not has_table_privilege('authenticated','{ledger}','select,insert,update,delete');
 assert not has_any_column_privilege('authenticated','{ledger}','select');
 assert not has_function_privilege('authenticated','fashion_select.guard_copy_revision()','execute');
 assert not has_function_privilege('authenticated','public.ms_select_claim(text,text,uuid)','execute');
 assert (select bool_and(relrowsecurity) from pg_class where oid in
   ('{ledger}'::regclass,'fashion_select.copy_revision'::regclass,'fashion_select.card'::regclass));
end $$;""")
print('PASS history unchanged, pre-migration and replayed receipts retained, RLS and privileges checked')

# Apply the actual migration on top of the original archived objects and decisions.
sql('update fashion_select.binding set enabled=false;')
sql(Path('supabase/migrations/20261217000200_select_permanent.sql').read_text(encoding='utf8'))
sql("""update fashion_select.binding set previous_end=ends,ends=null,enabled=true;
do $$ begin
 assert not has_column_privilege('authenticated','fashion_select.binding','sources','update');
 assert not has_column_privilege('grach_moda_publisher','fashion_select.binding','enabled','update');
 assert not has_column_privilege('grach_moda_publisher','fashion_select.binding','ends','update');
 assert not has_function_privilege('authenticated','public.ms_select_claim(text,text,uuid,jsonb,uuid)','execute');
 assert not has_function_privilege('authenticated','public.ms_select_check(text,text,uuid)','execute');
 assert not has_function_privilege('grach_moda_publisher','public.ms_select_check(text,text,uuid)','execute');
 assert not has_column_privilege('authenticated','fashion_select.binding','source_ack','update');
 assert not has_column_privilege('grach_moda_publisher','fashion_select.binding','send_check','update');
 assert not exists(table public.qa_before except table public.myspace_editorial_publications);
end $$;""")
assert history == sql(command(1, 'history', 'B'))
assert json.loads(sql(command(3, 'copy')))['revision'] == 1
sql(command(1, 'edit'), conflict=True)
print('PASS permanent binding keeps both sessions, original cards, revisions, rejection and receipts')
sql(Path('tests/select-permanent.sql').read_text(encoding='utf8'))
print('PASS registry revocation, offline and stale GCC replies, exact single-use claim, multi-part receipts and disable')
