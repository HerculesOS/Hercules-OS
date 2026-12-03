-- Read-only. Run before the seven pending migrations; absent new fields are expected.
with expected(table_name,column_name,expected_type,is_new) as (values
 ('course_templates','id','uuid',false),('course_templates','organisation_id','uuid',false),
 ('course_templates','name','text',false),('course_templates','code','text',false),
 ('course_templates','duration_days','integer',false),
 ('course_templates','default_start_time','time without time zone',false),('course_templates','default_end_time','time without time zone',false),
 ('course_templates','notes','text',false),('course_templates','default_price','numeric',false),
 ('course_templates','default_duration','text',true),('course_templates','certificate_validity_years','integer',true),
 ('course_templates','timezone','text',true),('course_templates','capacity','integer',true),
 ('course_templates','source_status','text',true),('course_templates','catalogue_status','text',true),
 ('course_templates','certificate_text_1','text',true),('course_templates','certificate_text_2','text',true),
 ('trainers','id','uuid',false),('trainers','organisation_id','uuid',false),('trainers','user_id','uuid',false),
 ('trainers','name','text',false),('trainers','email','text',false),('trainers','phone','text',false),('trainers','notes','text',false),
 ('trainers','source_status','text',true),('trainers','catalogue_status','text',true)
)
select e.table_name,e.column_name,e.expected_type,c.data_type as actual_type,
 case when c.column_name is null then case when e.is_new then 'REVIEW' else 'FAIL' end
 when c.data_type=e.expected_type then 'PASS' else 'FAIL' end as status,
 case when c.column_name is null and e.is_new then 'Expected addition in migration 7; no source rows seeded'
 when c.column_name is null then 'Required existing column is missing'
 when c.data_type<>e.expected_type then 'Review type before running migrations' else 'Compatible' end as detail
from expected e left join information_schema.columns c
on c.table_schema='public' and c.table_name=e.table_name and c.column_name=e.column_name
order by e.table_name,e.column_name;
