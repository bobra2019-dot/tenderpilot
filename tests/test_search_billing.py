import unittest
from unittest.mock import patch

from app import billing, main


class FakeConnection:
    def __init__(self, rows):
        self.rows = rows
    def execute(self, query, params):
        return self
    def fetchall(self):
        return self.rows
    def close(self):
        pass


def tender(**overrides):
    result = dict(title='Поставка насосов', customer='Завод', customer_inn='123', ext_id='42',
                  tz_text='', description='', okpd='28.13', region='Москва', sum=1000,
                  deadline='2030-01-01', stage='new', platform='eis', law='44-ФЗ',
                  category='', ingested=1, analysis=None, match={'score': 50},
                  margin={'margin_pct': 10})
    result.update(overrides)
    return result


class SearchTests(unittest.TestCase):
    def search(self, rows, **kwargs):
        with patch.object(main.db, 'connect', return_value=FakeConnection(rows)), \
             patch.object(main.db, 'get_company', return_value={}), \
             patch.object(main, 'row_to_tender', side_effect=lambda conn, row, company: row):
            return main.list_tenders(user={'id': 1}, **kwargs)

    def test_combined_filters_and_keywords(self):
        rows = [tender(), tender(title='Другое', sum=500), tender(region='Казань')]
        result = self.search(rows, q='насосов 28.13', region='моск', min_sum=900,
                             max_sum=1100, deadline_from='2029-01-01', deadline_to='2030-01-01')
        self.assertEqual(result['total'], 1)
        self.assertEqual(result['items'][0]['ext_id'], '42')

    def test_pagination_and_deadline_missing_last(self):
        rows = [tender(ext_id=str(i), deadline='' if i == 0 else '2030-01-01') for i in range(60)]
        result = self.search(rows, sort='deadline', limit=10, offset=50)
        self.assertEqual(result['total'], 60)
        self.assertEqual(len(result['items']), 10)
        self.assertEqual(result['items'][-1]['deadline'], '')

    def test_invalid_payment_period(self):
        with self.assertRaises(ValueError):
            billing.create_payment(None, 1, 'solo', 'invalid')

    def test_online_payment_never_fakes_success(self):
        with patch.object(main.db, 'connect', return_value=FakeConnection([])):
            result = main.billing_pay(main.InvoiceIn(plan='solo'), {'id': 1})
        self.assertFalse(result['ok'])
        self.assertEqual(result['mode'], 'invoice')


if __name__ == '__main__':
    unittest.main()
