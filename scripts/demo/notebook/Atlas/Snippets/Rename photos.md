---
title: Rename photos
tags: [code]
---

# Rename photos by date

A small script for the garden photos: it puts the date first, so they sort.

```ts
import { readdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';

for (const name of readdirSync('photos')) {
  const path = join('photos', name);
  const day = statSync(path).mtime.toISOString().slice(0, 10);
  if (!name.startsWith(day)) renameSync(path, join('photos', `${day} ${name}`));
}
```
