import os
import requests
from dotenv import load_dotenv

load_dotenv('c:/Users/ragha/Desktop/raghu_docs/gigi/.env')
key = os.getenv('TRIGGER_SECRET_KEY')
run_id = 'run_zdkr8y6u2e9gntrnw3iec'

for url in [
    f'https://api.trigger.dev/api/v1/runs/{run_id}',
    f'https://api.trigger.dev/api/v1/runs/{run_id}/result',
    f'https://api.trigger.dev/api/v3/runs/{run_id}',
]:
    res = requests.get(url, headers={'Authorization': f'Bearer {key}'})
    print(f"\n{url} -> HTTP {res.status_code}")
    print(res.text[:150]) # print start of body to see if HTML or JSON
