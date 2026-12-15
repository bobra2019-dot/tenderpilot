"""Smoke tests for the combined server features and search/billing migration."""
import os
import tempfile
import unittest
from unittest.mock import patch
from fastapi.testclient import TestClient
from app import db, main


class ServerMergeTests(unittest.TestCase):
    def test_startup_and_server_features_with_existing_data(self):
        with tempfile.TemporaryDirectory() as tmp, \
             patch.object(db, 'DB_PATH', os.path.join(tmp, 'test.db')), \
             patch.object(main.scheduler, 'start'), patch.object(main.scheduler, 'stop'), \
             patch.object(main.ingest, 'ensure_dirs'):
            db.init_db()
            conn = db.connect()
            conn.execute("INSERT INTO tenders (user_id, title, customer, region, sum, deadline, stage, platform, law, category) VALUES (1, 'Особый насос', 'Заказчик', 'Москва', 1000, '2030-01-01', 'new', 'eis', '44-ФЗ', '')")
            conn.commit()
            conn.close()
            main.app.dependency_overrides[main.current_user] = lambda: {'id': 1, 'role': 'owner'}
            try:
                with TestClient(main.app) as client:
                    search = client.get('/api/tenders', params={'q': 'Особый насос', 'region': 'Москва'})
                    self.assertEqual(search.status_code, 200)
                    self.assertEqual(search.json()['total'], 1)
                    for path in ('/api/autosearch', '/api/tenders/cleanup', '/api/billing'):
                        result = client.get(path)
                        self.assertEqual(result.status_code, 200, path)
                    # Public requisites are explicit opt-in; private bank details stay private.
                    response = client.put('/api/admin/billing', json={
                        'public_name': '<Пример>', 'public_inn': '123456789012',
                        'account': 'PRIVATE-BANK-ACCOUNT', 'inn': 'PRIVATE-INN'})
                    self.assertEqual(response.status_code, 200)
                    page = client.get('/legal')
                    self.assertIn('123456789012', page.text)
                    self.assertIn('&lt;Пример&gt;', page.text)
                    self.assertNotIn('PRIVATE-BANK-ACCOUNT', page.text)
                    self.assertNotIn('PRIVATE-INN', page.text)
                    self.assertEqual(client.put('/api/admin/billing', json={'public_inn': 'bad'}).status_code, 400)
                    self.assertEqual(client.put('/api/admin/billing', json={'public_inn': '', 'public_name': ''}).status_code, 200)
                    self.assertNotIn('123456789012', client.get('/legal').text)
                    with patch.dict(os.environ, {'YOOKASSA_TEST_MODE': 'true', 'YOOKASSA_SHOP_ID': '1',
                                                 'YOOKASSA_SECRET_KEY': 'secret', 'PUBLIC_URL': 'https://example.ru'}):
                        self.assertFalse(client.get('/api/plans').json()['payment']['card'])
                        main.app.dependency_overrides[main.current_user] = lambda: {'id': 1, 'role': 'manager'}
                        self.assertFalse(client.get('/api/billing').json()['online_enabled'])
                        self.assertEqual(client.post('/api/billing/pay', json={'plan': 'solo'}).status_code, 403)
                        main.app.dependency_overrides[main.current_user] = lambda: {'id': 1, 'role': 'owner'}
                        self.assertTrue(client.get('/api/billing').json()['online_enabled'])
                    tid = search.json()['items'][0]['id']
                    self.assertEqual(client.get(f'/api/tenders/{tid}/intel').status_code, 200)
            finally:
                main.app.dependency_overrides.clear()
