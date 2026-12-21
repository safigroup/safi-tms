-- Five trip-cost categories split out of "other", which had become the
-- third most used: what was filed there was mostly parking, container
-- offloading fees, GPS tracking, money-transfer and withdrawal fees, and
-- penalties (late exit at a border, an expired visa, a change of driver).
--
--   parking        parking, overnight or in a queue
--   offloading     offloading, container offloading and handling fees
--   tracking       GPS tracking: the tracker, its installation or service
--   transfer_fees  fees for sending or withdrawing money (bank, M-Pesa)
--   penalties      penalties and fines other than police: late exit, visas
--
-- Only the values are added here; costs already filed under "other" are
-- moved separately, after the app that offers these is live.
alter type public.cost_category add value if not exists 'parking';
alter type public.cost_category add value if not exists 'offloading';
alter type public.cost_category add value if not exists 'tracking';
alter type public.cost_category add value if not exists 'transfer_fees';
alter type public.cost_category add value if not exists 'penalties';
