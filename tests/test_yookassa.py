import os
import sqlite3
import unittest
from unittest.mock import patch
from app import billing

PROVIDER_ID = '23d93cac-000f-5000-8000-126628f15141'
ENV = {'YOOKASSA_SHOP_ID': '12345', 'YOOKASSA_SECRET_KEY': 'secret', 'PUBLIC_URL': 'https://example.ru'}

class YooKassaTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(':memory:')
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("CREATE TABLE users (id INTEGER PRIMARY KEY, plan TEXT, plan_until TEXT, trial_until TEXT, analyses_used INTEGER, analyses_period TEXT)")
        self.conn.execute("INSERT INTO users VALUES (1, 'trial', '', '', 0, '')")
        billing.add_billing_columns(self.conn)

    def tearDown(self):
        self.conn.close()

    def remote(self, local_id, status='succeeded', value='6900.00'):
        return {'id': PROVIDER_ID, 'status': status, 'paid': status == 'succeeded', 'test': False,
                'amount': {'value': value, 'currency': 'RUB'},
                'metadata': {'payment_id': str(local_id), 'user_id': '1'}}

    @patch.dict(os.environ, ENV)
    def test_create_redirect_and_confirm_only_once(self):
        response = {'id': PROVIDER_ID, 'test': False, 'confirmation': {'confirmation_url': 'https://yoomoney.ru/payments/123'}}
        with patch.object(billing, '_provider_request', return_value=response) as provider:
            created = billing.create_online_payment(self.conn, 1, 'solo', 'month')
        self.assertEqual(provider.call_args.kwargs['json']['amount']['value'], '6900.00')
        self.assertTrue(provider.call_args.kwargs['headers']['Idempotence-Key'])
        with patch.object(billing, '_provider_request', return_value=self.remote(created['payment_id'])):
            self.assertEqual(billing.reconcile_payment(self.conn, PROVIDER_ID)['status'], 'paid')
            until = self.conn.execute('SELECT plan_until FROM users WHERE id=1').fetchone()[0]
            billing.reconcile_payment(self.conn, PROVIDER_ID)
            self.assertEqual(self.conn.execute('SELECT plan_until FROM users WHERE id=1').fetchone()[0], until)

    def test_untrusted_amount_or_user_cannot_activate(self):
        p = billing.create_payment(self.conn, 1, 'solo', 'month', 'card')
        with patch.object(billing, '_provider_request', return_value=self.remote(p['id'], value='1.00')):
            with self.assertRaises(ValueError): billing.reconcile_payment(self.conn, PROVIDER_ID)
        with patch.object(billing, '_provider_request', return_value=self.remote(p['id'])):
            with self.assertRaises(ValueError): billing.reconcile_payment(self.conn, PROVIDER_ID, expected_uid=2)
        self.assertEqual(self.conn.execute('SELECT plan FROM users WHERE id=1').fetchone()[0], 'trial')

    def test_webhook_before_create_response_can_bind_payment(self):
        p = billing.create_payment(self.conn, 1, 'solo', 'month', 'card')
        with patch.object(billing, '_provider_request', return_value=self.remote(p['id'])):
            result = billing.reconcile_payment(self.conn, PROVIDER_ID)
        self.assertEqual(result['provider_id'], PROVIDER_ID)
        self.assertEqual(result['status'], 'paid')

    @patch.dict(os.environ, {**ENV, 'YOOKASSA_TEST_MODE': 'true'})
    def test_test_payment_cannot_change_subscription(self):
        response = {'id': PROVIDER_ID, 'test': True, 'confirmation': {'confirmation_url': 'https://yoomoney.ru/payments/123'}}
        with patch.object(billing, '_provider_request', return_value=response):
            created = billing.create_online_payment(self.conn, 1, 'solo', 'month')
        remote = self.remote(created['payment_id'])
        remote['test'] = True
        with patch.object(billing, '_provider_request', return_value=remote):
            result = billing.reconcile_payment(self.conn, PROVIDER_ID)
        self.assertEqual(result['status'], 'paid')
        self.assertEqual(self.conn.execute('SELECT plan FROM users WHERE id=1').fetchone()[0], 'trial')
        with self.assertRaises(ValueError): billing.mark_paid(self.conn, created['payment_id'])

    @patch.dict(os.environ, {**ENV, 'YOOKASSA_TEST_MODE': 'true'})
    def test_test_mode_rejects_live_shop(self):
        response = {'id': PROVIDER_ID, 'test': False, 'confirmation': {'confirmation_url': 'https://yoomoney.ru/payments/123'}}
        with patch.object(billing, '_provider_request', return_value=response):
            with self.assertRaises(ValueError): billing.create_online_payment(self.conn, 1, 'solo', 'month')

    def test_live_payment_rejects_test_provider(self):
        p = billing.create_payment(self.conn, 1, 'solo', 'month', 'card')
        remote = self.remote(p['id']); remote['test'] = True
        with patch.object(billing, '_provider_request', return_value=remote):
            with self.assertRaises(ValueError): billing.reconcile_payment(self.conn, PROVIDER_ID)
        self.assertEqual(self.conn.execute('SELECT plan FROM users WHERE id=1').fetchone()[0], 'trial')

    @patch.dict(os.environ, ENV)
    def test_reject_foreign_redirect(self):
        response = {'id': PROVIDER_ID, 'test': False, 'confirmation': {'confirmation_url': 'https://evil.example/pay'}}
        with patch.object(billing, '_provider_request', return_value=response):
            with self.assertRaises(ValueError): billing.create_online_payment(self.conn, 1, 'solo', 'month')

if __name__ == '__main__': unittest.main()
