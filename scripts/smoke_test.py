# اختبار دخاني على خادم شغّال: ADMIN_PIN=... python3 scripts/smoke_test.py   (BASE_URL افتراضيًا http://127.0.0.1:5080)
import json,urllib.request,urllib.error,collections,os
B=os.environ.get('BASE_URL','http://127.0.0.1:5080')+'/api'
PIN=os.environ['ADMIN_PIN']; H={'X-Admin-Pin':PIN}
bank={q['id']:q for q in json.load(open('content/questions.json'))}
def call(p,m='GET',body=None,h=None):
    r=urllib.request.Request(B+p,method=m,data=json.dumps(body).encode() if body is not None else None,headers={'Content-Type':'application/json',**(h or {})})
    try:
        with urllib.request.urlopen(r) as f: return f.status,json.loads(f.read() or 'null')
    except urllib.error.HTTPError as e:
        try: return e.code,json.loads(e.read())
        except Exception: return e.code,None
def play(name,orbit,acc=1.0,dept='الأمن السيبراني'):
    st,r=call('/sessions','POST',dict(name=name,department=dept,phone='0501234567',orbit=orbit)); assert st==200,(st,r)
    sid=r['sessionId'];q=r['question'];ids=[];n=0
    while True:
        qq=bank[q['id']];ids.append(q['id'])
        assert sorted(q['o'])==sorted(qq['o']) and q['q']==qq['q'] and 'a' not in q and 'x' not in q
        right=q['o'].index(qq['o'][qq['a']])
        ch=right if (n%10)/10<acc else (right+1)%4
        st,res=call(f'/sessions/{sid}/answer','POST',dict(index=q['index'],choice=ch)); assert st==200,(st,res)
        assert res['correctChoice']==right; n+=1
        if res['final']: return ids,res
        q=res['next']
assert call('/config')[1]['counts']=={'round':20}
for orbit in ['pos','idn','jdg','trt']:
    ids,res=play('اختبار '+orbit,orbit); assert len(ids)==20==res['final']['total']==res['final']['correct']
    assert {i.split('-')[0] for i in ids}=={orbit}; print('orbit',orbit,'ok score',res['final']['score'])
ids,_=play('مزيج','mix'); c=collections.Counter(i.split('-')[0] for i in ids); assert set(c.values())=={5} and len(c)==4; print('mix 5x4 ok')
seqs={tuple(play(f'r{i}','jdg')[0]) for i in range(5)}; print('distinct sequences of 5:',len(seqs)); assert len(seqs)>=4
sid=call('/sessions','POST',dict(name='حارس',department='الإدارة',phone='0501234567',orbit='pos'))[1]
print('bad index',call(f"/sessions/{sid['sessionId']}/answer",'POST',dict(index=5,choice=0))[0])
assert call(f"/sessions/{sid['sessionId']}/answer",'POST',dict(index=1,choice=-1))[1]['correct'] is False
assert call(f"/sessions/{sid['sessionId']}/answer",'POST',dict(index=1,choice=0))[0]==409
assert call('/sessions/zzz/answer','POST',dict(index=1,choice=0))[0]==404
for bad in [dict(name='',department='ب',phone='0501234567'),dict(name='ok name',phone='0501234567'),dict(name='ok name',department='x',phone='0501234567'),dict(name='ok name',department='الإدارة',phone='123'),dict(name='ok name',department='الإدارة',phone='0501234567',orbit='zz')]:
    assert call('/sessions','POST',bad)[0]==400,bad
print('validation ok (name, department, phone, orbit)')
ids,res=play('نصف','idn',acc=.5); f=res['final']; print('half',f['correct'],'/',f['total'],f['score'])
lb=call('/leaderboard?limit=3')[1]; assert 'phone' not in json.dumps(lb) and 'department' not in json.dumps(lb); print('leaderboard hides phone and department')
assert call('/admin/summary')[0]==401 and call('/admin/summary',h={'X-Admin-Pin':'x'})[0]==401
s=call('/admin/summary',h=H)[1]; assert s['poolSize']==120 and s['byDepartment']; print({k:s[k] for k in ['rounds','participants','pct','avgScore','poolSize']})
rounds=call('/admin/rounds',h=H)[1]; assert all('phone' in x and 'department' in x for x in rounds)
st=call('/admin/winners?top=3',h=H); assert st[0]==200
assert call('/admin/winners')[0]==401
print('smoke ok')
