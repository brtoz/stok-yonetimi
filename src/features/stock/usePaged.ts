import { useState } from 'react';

import type { Db } from '@/db/types';
import { useQuery } from '@/ui';

/** Kaydırdıkça uzayan liste. `query`, verilen sınır kadar satır döndürmelidir. */
export function usePaged<T>(query: (db: Db, limit: number) => Promise<T[]>, deps: unknown[] = [], page = 50) {
  const [limit, setLimit] = useState(page);
  const { data, error, refresh } = useQuery((db) => query(db, limit + 1), [limit, ...deps]);
  const hasMore = !!data && data.length > limit;
  return {
    items: data?.slice(0, limit), error, refresh, hasMore,
    loadMore: () => { if (hasMore) setLimit(limit + page); },
  };
}
