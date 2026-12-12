delete from public.material_prices
where updated_by is null
  and (material, rate_per_kg) in (
    ('plastic', 14),
    ('paper', 10),
    ('metal', 26),
    ('glass', 8),
    ('ewaste', 40)
  );
