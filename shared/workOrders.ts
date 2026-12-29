/*
 * The Work Order Agreement: the company's one-page form for insurance jobs, word for word.
 * The CRM fills in the blanks from the job; the homeowner signs it online.
 */

export interface WorkOrderFields {
  ownerName: string;
  insuranceCompany: string;
  address: string;
  phone: string;
  email: string;
  policyNumber: string;
  claimNumber: string;
}

export const WORK_ORDER_FIELDS: { key: keyof WorkOrderFields; label: string }[] = [
  { key: 'ownerName', label: 'Owner Name' },
  { key: 'insuranceCompany', label: 'Insurance Company' },
  { key: 'address', label: 'Property Address' },
  { key: 'phone', label: 'Phone Number' },
  { key: 'email', label: 'Email' },
  { key: 'policyNumber', label: 'Policy #' },
  { key: 'claimNumber', label: 'Claim #' },
];

export const emptyWorkOrderFields = (): WorkOrderFields => ({ ownerName: '', insuranceCompany: '', address: '', phone: '', email: '', policyNumber: '', claimNumber: '' });

/** A piece of a paragraph: plain, bold, or bold and underlined. */
export type WorkOrderRun = { text: string; bold?: boolean; underline?: boolean };

export const WORK_ORDER_SECTIONS: { title: string; underline?: boolean; body: WorkOrderRun[] }[] = [
  {
    title: 'Authorization of Work',
    underline: true,
    body: [
      { text: 'The Owner authorizes NC Farmer Roofing to perform roofing work necessary to repair or replace the roof at the above property as related to the insurance claim. ' },
      { text: 'If ', bold: true },
      { text: 'the claim is denied, there is no liability to NC Farmer Roofing.', bold: true, underline: true },
    ],
  },
  {
    title: 'Insurance Claim Approval',
    body: [
      { text: 'NC Farmer Roofing agrees to complete the roofing work for the ' },
      { text: 'approved amount determined by the Owner’s insurance company', bold: true },
      { text: ' for the roofing portion of the claim.' },
    ],
  },
  {
    title: 'Contractor Assignment',
    body: [
      { text: 'The Owner agrees that ' },
      { text: 'NC Farmer Roofing will perform the roofing work covered by the insurance claim', bold: true },
      { text: ' and will not hire another contractor to complete the roof replacement included in the approved scope.' },
    ],
  },
  {
    title: 'Deductible Responsibility',
    body: [
      { text: 'The Owner understands that any ' },
      { text: 'insurance deductible is the responsibility of the Owner', bold: true },
      { text: ' and is not included in the insurance payment.' },
    ],
  },
  {
    title: 'No Guarantee of Claim Approval',
    body: [{ text: 'NC Farmer Roofing does not guarantee that the insurance claim will be approved. If the insurance claim is denied, the Owner is not obligated to proceed with the roofing work.' }],
  },
];

export const WORK_ORDER_STATUS_LABELS = { draft: 'Not sent yet', sent: 'Sent, waiting for signature', signed: 'Signed', void: 'Voided' } as const;
