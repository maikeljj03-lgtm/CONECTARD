-- El autor puede subir o reintentar adjuntos mientras su reporte espera aprobación.
-- Esta política debe permitir en_revision; la versión anterior solo permitía reportado.
drop policy if exists "Authors upload media to their reports" on storage.objects;
create policy "Authors upload media to their reports"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'report-media'
    and array_length(storage.foldername(name), 1) = 1
    and exists (
      select 1 from public.reports r
      where r.id::text = (storage.foldername(name))[1]
        and r.author_id = (select auth.uid())
        and r.status = 'en_revision'
        and r.created_at > now() - public.report_edit_window()
    )
  );

drop policy if exists "Authors delete media from their reports" on storage.objects;
create policy "Authors delete media from their reports"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'report-media'
    and array_length(storage.foldername(name), 1) = 1
    and exists (
      select 1 from public.reports r
      where r.id::text = (storage.foldername(name))[1]
        and r.author_id = (select auth.uid())
        and r.status = 'en_revision'
        and r.created_at > now() - public.report_edit_window()
    )
  );
