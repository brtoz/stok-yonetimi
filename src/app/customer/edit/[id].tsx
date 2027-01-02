import { CustomerForm } from '@/features/customers/CustomerForm';
import { backToCustomer, WithCustomer } from '@/features/customers/WithCustomer';

export default function EditCustomerScreen() {
  return <WithCustomer title="Müşteriyi düzenle">{(customer) => <CustomerForm key={customer.id} customer={customer} onSaved={backToCustomer} />}</WithCustomer>;
}
