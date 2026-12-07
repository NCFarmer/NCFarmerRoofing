-- The Inspection scheduled / Inspection complete stages were removed; anything still in them goes back to New lead.
UPDATE jobs SET stage = 'new_lead' WHERE stage IN ('inspection_scheduled', 'inspection_complete');
