#!/usr/bin/env python3
import os
import sys
sys.path.append('/Users/javier/repos/desing-orders/backend')

from app.supabase_storage import get_supabase_storage
from dotenv import load_dotenv

load_dotenv('/Users/javier/repos/desing-orders/backend/.env')

def test_supabase_config():
    print("🔍 Testing Supabase Storage Configuration...")
    
    try:
        storage = get_supabase_storage(os.getenv("RECEIPT_STAFF_ACCESS_TOKEN", ""))
        print(f"✅ Supabase client initialized")
        print(f"🪣 Bucket name: {storage.bucket_name}")
        print(f"🌐 Supabase URL: {storage.url}")
        
        with storage.bucket() as bucket:
            bucket.list("comprobantes", {"limit": 1})
        print("✅ Staff token can list the configured receipt folder")
            
    except Exception as e:
        print(f"❌ Error initializing Supabase: {e}")

if __name__ == "__main__":
    test_supabase_config()