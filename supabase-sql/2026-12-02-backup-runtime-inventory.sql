-- READ ONLY. Owner may run in SQL Editor or save privately with psql.
-- Metadata only: no passwords, cron command text, webhook args, tokens or URLs.
with inventory as (
 select 'server'::text as area,current_database()::text as object_name,
 jsonb_build_object('version',version(),'server_version_num',current_setting('server_version_num'),
   'encoding',pg_encoding_to_char(d.encoding),'collate',d.datcollate,'ctype',d.datctype,
   'locale_provider',to_jsonb(d)->>'datlocprovider','icu_locale',coalesce(to_jsonb(d)->>'daticulocale',to_jsonb(d)->>'datlocale'),
   'preloads',current_setting('shared_preload_libraries'),'cron_launch_active_jobs',current_setting('cron.launch_active_jobs',true)) as detail
 from pg_database d where d.datname=current_database()
 union all
 select 'extension',e.extname,jsonb_build_object('version',e.extversion,'schema',n.nspname)
 from pg_extension e join pg_namespace n on n.oid=e.extnamespace
 union all
 select 'optional relation',name,jsonb_build_object('present',to_regclass(name) is not null)
 from (values('cron.job'),('cron.job_run_details'),('net.http_request_queue'),('net._http_response'),('vault.secrets'),('storage.buckets'),('storage.objects')) r(name)
 union all
 select 'trigger',n.nspname||'.'||c.relname||':'||t.tgname,
 jsonb_build_object('enabled',t.tgenabled,'function',t.tgfoid::regprocedure::text,'argument_count',t.tgnargs,
 'definition_fingerprint',md5(pg_get_triggerdef(t.oid)),
 'network_hint',p.prosrc ~* 'http|pg_net|dblink|curl|smtp|webhook|net\.' or p.proname ~* 'http|webhook')
 from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace
 join pg_proc p on p.oid=t.tgfoid where not t.tgisinternal
 union all
 select 'event trigger',e.evtname,jsonb_build_object('event',e.evtevent,'enabled',e.evtenabled,'function',e.evtfoid::regprocedure::text)
 from pg_event_trigger e
 union all
 select 'subscription',s.subname,jsonb_build_object('enabled',s.subenabled,'owner',pg_get_userbyid(s.subowner),'connection_details','REDACTED')
 from pg_subscription s
 union all
 select 'foreign server',s.srvname,jsonb_build_object('wrapper',f.fdwname,'options','REDACTED; review privately')
 from pg_foreign_server s join pg_foreign_data_wrapper f on f.oid=s.srvfdw
 union all
 select 'role',r.rolname,jsonb_build_object('login',r.rolcanlogin,'superuser',r.rolsuper,'bypass_rls',r.rolbypassrls,'password','NOT READ')
 from pg_roles r where r.rolname !~ '^pg_'
)
select * from inventory order by area,object_name;
