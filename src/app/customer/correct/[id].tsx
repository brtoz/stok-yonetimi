import { CorrectionForm } from '@/features/customers/DebtForms';
import { WithCustomer } from '@/features/customers/WithCustomer';

export default function CorrectionScreen() {
  return <WithCustomer title="Borç sil veya düzelt">{(customer) => <CorrectionForm key={customer.id} customer={customer} />}</WithCustomer>;
}
