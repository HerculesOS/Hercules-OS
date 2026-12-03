export function csv(headers, rows) {
  const quote = (value) => `"${String(value ?? '').replaceAll('"','""')}"`
  return [headers, ...rows].map((row) => row.map(quote).join(',')).join('\r\n')
}
export function migrationFiles({ delegates = 2 } = {}) {
  const eventHeaders = ['Start Date','End Date/Time','Type','Code','Title','Course - ID','IHT Account - Name','IHT Registration - Account Project Registration Amount','Lifecycle State','Primary Instructor - Name','Location Address','Parent - ID','Parent - Code','Disposition','Classroom Start','Classroom End']
  const event = ['Monday, 4 January 2027','Monday, 11 January 2027 17:00:00','iht','FA','Synthetic First Aid','course-1','Synthetic School','500','published','Synthetic Trainer','Synthetic venue']
  return {
    clients: csv(['Name','Primary Contact - First Name','Primary Contact - Last Name','Primary Contact - Email (Primary)','Telephone Number','Address Street','Address Town','Address Postcode','Notes'], [['Synthetic School','Synthetic','Contact','office@example.test','012345','1 Synthetic Road','Test Town','TE1 1ST','First line\nSecond line, with comma']]),
    delegates: csv(['Name','Primary Account - Name','Email (Primary)','Telephone Number','Notes'], Array.from({ length: delegates }, (_,i) => [`Synthetic Learner ${i+1}`,'Synthetic School','office@example.test','',''])),
    events: csv(eventHeaders, [[...event,'','','multisession','',''], [...event,'parent-1','FA','session','04/01/2027 09:00','04/01/2027 17:00'], [...event,'parent-1','FA','session','11/01/2027 09:00','11/01/2027 17:00']]),
    registrations: csv(['ID','Contact - Name','Contact - Email (Primary)','Contact - Primary Account - Name','Contact - Primary Account - ID','Event - ID','Event - Code','Event - Start Date/Time'], Array.from({ length: delegates }, (_,i) => [`registration-${i+1}`,`Synthetic Learner ${i+1}`,'office@example.test','Synthetic School','account-1',i%2 ? 'child-1' : 'parent-1','FA','Monday, 4 January 2027 09:00:00'])),
    invoices: csv(['ID','Invoice Number','Account Invoiced - Name','Account Invoiced - ID','Invoice Date','Gross Total','Net Total','Total Tax','Status','Customer Reference'], [['invoice-1','5001','Synthetic School','account-1','05/01/2027','120','100','20','Final','SYNTHETIC-PO']]),
  }
}

// Synthetic rows, using the V2 reports' actual header shapes, not customer data.
export function migrationSevenFiles() {
  return { ...migrationFiles(),
    catalogue:csv(['ID','Code','Title','Encoded ID','Days','Default Start Time','Default End Time'],[
      ['course-1','FA','Synthetic First Aid','synthetic-course-encoded','2','09:00','16:00'],
    ]),
    trainers:csv(['ID','Name','Email','Home Telephone Number'],[['trainer-1','Synthetic Trainer','trainer@example.test','']]),
  }
}

export function migrationV2Files() {
  return {
    clients: csv(['ID','Encoded ID','Name','Primary Contact - Name','Primary Contact - Email (Primary)','Telephone Number','Address Street'], [
      ['100','encoded-account-100','Synthetic School','Synthetic Contact','office@example.test','','Synthetic Road'],
      ['101','encoded-account-101','Synthetic School','Other Contact','other@example.test','','Other Synthetic Road'],
    ]),
    delegates: csv(['ID','Encoded ID','Name','Primary Account - ID','Primary Account - Encoded ID','Primary Account - Name','Email (Primary)'], [
      ['200','encoded-person-200','Synthetic Learner','100','encoded-account-100','Synthetic School','shared@example.test'],
      ['201','encoded-person-201','Other Learner','101','encoded-account-101','Synthetic School','shared@example.test'],
    ]),
    events: csv(['Start Date','End Date/Time','Type','Code','Title','Parent - ID','Parent - Code','Classroom Start','Classroom End','Disposition','ID','Encoded ID','Course - ID'], [
      ['Monday, 4 January 2027','Monday, 11 January 2027 17:00:00','public','QA','Synthetic Course','','','','','multisession','300','encoded-course-300','synthetic-course'],
      ['Monday, 4 January 2027','Monday, 4 January 2027 17:00:00','public','QA','Synthetic Course','300','QA','04/01/2027 09:00','04/01/2027 17:00','session','301','encoded-session-301','synthetic-course'],
      ['Monday, 11 January 2027','Monday, 11 January 2027 17:00:00','public','QA','Synthetic Course','300','QA','11/01/2027 09:00','11/01/2027 17:00','session','302','encoded-session-302','synthetic-course'],
    ]),
    registrations: csv(['ID','Contact - Name','Contact - Email (Primary)','Contact - Primary Account - Name','Contact - Primary Account - ID','Event - ID','Event - Encoded ID','Event - Parent - ID','Event - Code','Event - Start Date/Time'], [
      ['400','Synthetic Learner','shared@example.test','Synthetic School','100','301','encoded-session-301','300','QA','Monday, 4 January 2027 09:00:00'],
      ['401','Other Learner','shared@example.test','Synthetic School','101','302','encoded-session-302','300','QA','Monday, 11 January 2027 09:00:00'],
    ]),
    invoices: csv(['ID','Encoded ID','Invoice Number','Tax Point','Date Finalised','Gross Total','Net Total','Total Tax','Status','Account Invoiced - ID','Account Invoiced - Encoded ID','Account Invoiced - Name','Customer Reference'], [
      ['500','encoded-invoice-500','5001','05-Jan-27','05/01/2027 12:15','120','100','20','Final','100','encoded-account-100','Synthetic School','SYNTHETIC-PO'],
    ]),
  }
}
