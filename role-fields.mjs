// A shortlist of understandable job titles across fields. Counts and
// eligibility come from the same edition and title filter as the story.
export const fields={
  'Software & data':['Data scientist','Data engineer','Data analyst','Software engineer','Full stack developer','DevOps engineer','Cloud engineer','Security engineer','Network engineer'],
  'Product & design':['Product designer','Product manager','Graphic designer','UX designer','Product owner','Design engineer','Web developer','Designer'],
  'Health & care':['Nurse','Pharmacist','Physical therapist','Medical assistant','Physician','Dentist','Care assistant','Veterinarian','Therapist'],
  'Sales & marketing':['Account manager','Sales associate','Marketing manager','Sales manager','Account executive','Sales representative','Marketing specialist','Business development manager'],
  'Engineering & trades':['Mechanical engineer','Electrical engineer','Electrician','Technician','Civil engineer','Maintenance technician','Project engineer','Mechanic'],
  'Finance & business':['Accountant','Financial analyst','Business analyst','Project manager','Consultant','Auditor','Controller','Finance manager'],
  'Operations & logistics':['Operations manager','Driver','Warehouse associate','Supply chain','Warehouse manager','Buyer','Dispatcher','Forklift operator'],
  'Education & people':['Teacher','Instructor','Recruiter','HR manager','Executive assistant','Administrative assistant','Trainer','Professor'],
  'Retail & hospitality':['Chef','Cook','Store manager','Customer service representative','Cashier','Barista','Receptionist','Restaurant manager']
}

// The search suggestions and the server's aggregate counters recognize the same
// skills. Unrecognized phrases must never become labels in a private report.
export const skills=['Python','SQL','Java','JavaScript','TypeScript','React','Rust','Go','Swift','Kotlin','AWS','Azure','GCP','Kubernetes','Docker','Linux','Salesforce','SAP','Excel','Power BI','Tableau','Figma','Machine learning','Artificial intelligence','Cybersecurity','UX','UI','DevOps','Snowflake','Spark','Terraform','Scala','Angular','Node.js','English','Spanish']
