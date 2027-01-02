import { OpeningForm } from '@/features/customers/DebtForms';
import { WithCustomer } from '@/features/customers/WithCustomer';

export default function OpeningScreen() {
  return <WithCustomer title="Defterden borç aktar">{(customer) => <OpeningForm key={customer.id} customer={customer} />}</WithCustomer>;
}
