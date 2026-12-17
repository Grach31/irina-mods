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
sql(Path('supabase/migrations/20261217152921_select_retry_after.sql').read_text(encoding='utf8'))
permanent = Path('tests/select-permanent.sql').read_text(encoding='utf8')
sql(permanent)
print('PASS registry revocation, offline and stale GCC replies, exact single-use claim, multi-part receipts and disable')

# Reuse the same isolated seed. Commit the first attempt so two real sessions race the resume.
sql(permanent.split('rollback to delayed;')[0] + 'rollback to delayed; reset role;' + """
do $$
declare
  k text:=lpad('12',32,'0')||'-0'; actor uuid:='9983fe8e-9a69-4ed5-b8ec-f8e056c2f280';
  spec jsonb:=jsonb_build_object('copy_revision',1,'fingerprint',current_setting('qa.fingerprint'));
  parts jsonb:=jsonb_build_array(spec||'{"kind":"album","count":10}',spec||'{"kind":"photo","count":1}',
    spec||'{"kind":"text","count":0}');
  ids jsonb:='[1,2,3,4,5,6,7,8,9,10]'; d text:=repeat('e',64);
  a uuid; probe uuid:=current_setting('qa.probe'); due timestamptz;
begin
  assert not has_function_privilege('authenticated','public.ms_select_claim(text,text,uuid,jsonb,uuid,timestamptz)','execute');
  assert not has_function_privilege('anon','public.ms_select_rate_limit(text,uuid,int,int)','execute');
  assert not has_function_privilege('authenticated','public.ms_select_rate_limit(text,uuid,int,int)','execute');
  assert not has_function_privilege('grach_moda_publisher','public.ms_select_rate_limit(text,uuid,int,int)','execute');
  assert not exists(table public.qa_before except select space,source_id,revision,plan,next_part,status,
    attempt_id,message_ids,error_code,updated_at from public.myspace_editorial_publications);
  a:=(public.ms_select_claim(k,d,actor,parts,probe)->>'attempt_id')::uuid;
  assert a is not null;
  assert public.ms_ep_checkpoint('select',k,a,0,ids)->'message_ids'=ids;
  assert public.ms_ep_checkpoint('select',k,a,0,'[1]')->>'error'='checkpoint_rejected';
  assert public.ms_ep_checkpoint('select',k,a,0,'[2,1,3,4,5,6,7,8,9,10]')->>'error'='checkpoint_rejected';
  assert public.ms_select_rate_limit(k,a,0,60) is null;
  due:=public.ms_select_rate_limit(k,a,1,60);
  assert due>clock_timestamp();
  assert public.ms_select_check(k,d,null)->>'error'='already_claimed';
  assert public.ms_select_claim(k,d,actor,parts,probe,due)->>'error'='already_claimed';
  -- Move only the disposable ledger clock. No waiting or production writes.
  update public.myspace_editorial_publications set select_retry_at=clock_timestamp()-interval '1 second'
    where source_id=k returning select_retry_at into due;
  assert public.ms_select_check(k,repeat('b',64),null)->>'error'='already_claimed';
  assert public.ms_select_claim(k,d,actor,parts,probe,due)->>'error'='select_sources_changed';
  probe:=(public.ms_select_check(k,d,null)->>'probe')::uuid;
  update fashion_select.binding set source_ack=probe;
  assert public.ms_select_claim(k,d,actor,parts,probe)->>'error'='already_claimed';
  assert public.ms_select_claim(k,d,actor,parts,probe,due+interval '1 second')->>'error'='already_claimed';
  assert public.ms_select_claim(k,d,actor,jsonb_set(parts,'{0,count}','9'),probe,due)->>'error'='partial_revision_changed';
  assert public.ms_select_claim(k,d,actor,parts-2,probe,due)->>'error'='partial_revision_changed';
  update fashion_select.binding set enabled=false;
  assert public.ms_select_claim(k,d,actor,parts,probe,due)->>'error'='select_sources_changed';
  update fashion_select.binding set enabled=true,send_check=jsonb_set(send_check,'{deadline}',to_jsonb(now()-interval '1 second'));
  assert public.ms_select_claim(k,d,actor,parts,probe,due)->>'error'='select_sources_changed';
  probe:=(public.ms_select_check(k,d,null)->>'probe')::uuid;
  update fashion_select.binding set source_ack=probe;
end $$;commit;""")
key = f'{12:032d}-0'
probe, at, previous, plan = sql(f"""select source_ack,select_retry_at,attempt_id,
  (select jsonb_agg(value-array['actor','target','confirmed_at'] order by i)
    from jsonb_array_elements(plan) with ordinality as x(value,i))
  from fashion_select.binding,{ledger} where source_id='{key}';""").split('|')
resume = f"""set role service_role; select public.ms_select_claim('{key}',repeat('e',64),
    '{owner}','{plan}','{probe}','{at}');"""
with ThreadPoolExecutor(2) as pool:
    replies = [json.loads(v) for v in pool.map(sql, [resume, resume])]
assert sum(r.get('error') == 'already_claimed' for r in replies) == 1, replies
success = next(r for r in replies if 'attempt_id' in r)
assert success['next_part'] == 1 and success['message_ids'] == list(range(1, 11))
token = success['attempt_id']
assert token != previous
sql(f"""set role service_role;
do $$ begin
  assert public.ms_ep_checkpoint('select','{key}','{previous}',1,'[11]')->>'error'='checkpoint_rejected';
  assert public.ms_ep_checkpoint('select','{key}','{token}',1,'[11]')->>'status'='publishing';
  assert public.ms_ep_checkpoint('select','{key}','{token}',1,'[11]')->>'status'='publishing';
  assert public.ms_ep_checkpoint('select','{key}','{token}',1,'[1]')->>'error'='checkpoint_rejected';
  assert public.ms_ep_checkpoint('select','{key}','{token}',2,'[12]')->>'status'='published';
  assert (select message_ids='[1,2,3,4,5,6,7,8,9,10,11,12]' and next_part=3 and select_retry_at is null
          from {ledger} where source_id='{key}');
end $$;""")
assert json.loads(sql(resume))['error'] == 'already_claimed'
print('PASS 429, lock, expired probe, changed plan, revocation, restart, two concurrent claim sessions, ordered IDs 1..12')
