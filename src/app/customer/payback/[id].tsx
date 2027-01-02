import { MoneyEntryForm } from '@/features/customers/MoneyEntryForm';
import { WithCustomer } from '@/features/customers/WithCustomer';

export default function PaybackScreen() {
  return <WithCustomer title="Para iadesi">{(customer) => <MoneyEntryForm key={customer.id} customer={customer} kind="payback" />}</WithCustomer>;
}
