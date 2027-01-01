import { z } from 'zod';

// In a query string an empty value (`?status=`) means "not given". Without this, `z.coerce.number()`
// would turn it into 0 and an enum or uuid check would refuse it.
export const blankIsAbsent = <T extends z.ZodType>(schema: T) => z.preprocess((value) => (value === '' ? undefined : value), schema);
