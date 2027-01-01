/** Remove the build output.
 *
 * The compiler does not remove outputs for sources that were deleted or
 * renamed, so a reproducible build starts from an empty dist/.
 */

import { rmSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');

rmSync(join(root, 'dist'), { recursive: true, force: true });
console.log('removed dist/');
