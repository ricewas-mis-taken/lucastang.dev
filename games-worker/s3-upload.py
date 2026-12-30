#!/usr/bin/env python3
"""Resumable R2 uploader over the S3 API. Creds from env: R2_KEY, R2_SECRET, R2_ACCOUNT.
Usage: s3-upload.py LIST.json [...] ; list = [{key,file}], content type from filename (a_b.json -> a/b)."""
import sys, os, json, boto3, mimetypes
from botocore.config import Config
from boto3.s3.transfer import TransferConfig
from concurrent.futures import ThreadPoolExecutor, as_completed
s3 = boto3.client('s3', endpoint_url=f"https://{os.environ['R2_ACCOUNT']}.r2.cloudflarestorage.com",
    aws_access_key_id=os.environ['R2_KEY'], aws_secret_access_key=os.environ['R2_SECRET'], region_name='auto',
    config=Config(retries={'max_attempts': 8, 'mode': 'adaptive'}, max_pool_connections=64, connect_timeout=20, read_timeout=120))
tc = TransferConfig(multipart_threshold=32<<20, multipart_chunksize=32<<20, max_concurrency=2)
B = 'riceology-games'
def one(key, f, ct):
    size = os.path.getsize(f)
    try:
        if s3.head_object(Bucket=B, Key=key)['ContentLength'] == size: return 'skip'
    except Exception: pass
    s3.upload_file(f, B, key, ExtraArgs={'ContentType': ct}, Config=tc)
    return 'up'
jobs = []
for lf in sys.argv[1:]:
    ct = os.path.basename(lf)[:-5].replace('_', '/', 1)
    for e in json.load(open(lf)): jobs.append((e['key'], e['file'], ct))
n = {'up': 0, 'skip': 0, 'fail': 0}
with ThreadPoolExecutor(int(os.environ.get("W","4"))) as ex:
    fs = {ex.submit(one, *j): j for j in jobs}
    for i, fu in enumerate(as_completed(fs), 1):
        try: n[fu.result()] += 1
        except Exception as e:
            n['fail'] += 1; print('FAIL', fs[fu][0], str(e)[:120], flush=True)
        if i % 100 == 0: print(i, len(jobs), n, flush=True)
print('DONE', n, flush=True)
