import { MoneyEntryForm } from '@/features/customers/MoneyEntryForm';
import { WithCustomer } from '@/features/customers/WithCustomer';

export default function CollectScreen() {
  return <WithCustomer title="Tahsilat al">{(customer) => <MoneyEntryForm key={customer.id} customer={customer} kind="collection" />}</WithCustomer>;
}
