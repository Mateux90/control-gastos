-- =====================================================================
-- 08 - Quitar el asistente de IA
-- El asistente se probó y se retiró. Esto borra lo que había creado
-- (si nunca se creó, no pasa nada). Se puede volver a ejecutar.
-- =====================================================================
drop function if exists public.registrar_uso_asistente();
drop table if exists public.uso_asistente;
