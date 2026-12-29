// The five registration systems. Every setting, list, match and limit is keyed
// by one of these, so FREE and PAID data can never mix.
const QUEUES = {
  '1v1_free': { label: '1v1 FREE', format: '1v1', type: 'free', code: '1F' },
  '1v1_paid': { label: '1v1 PAID', format: '1v1', type: 'paid', code: '1P' },
  '2v2_free': { label: '2v2 FREE', format: '2v2', type: 'free', code: '2F' },
  '2v2_paid': { label: '2v2 PAID', format: '2v2', type: 'paid', code: '2P' },
  '4v4_free': { label: '4v4 FREE', format: '4v4', type: 'free', code: '4F' },
  '4v4_paid': { label: '4v4 PAID', format: '4v4', type: 'paid', code: '4P' },
};
const QUEUE_KEYS = Object.keys(QUEUES);
const MAX_SLOTS = 64;
module.exports = { QUEUES, QUEUE_KEYS, MAX_SLOTS };
