// 截图通道只读取数据目录 artifacts 下的常规 PNG，并仅放行单一 .evidence 隐藏目录段。
import fs from 'node:fs';
import path from 'node:path';

export function ensure(condition, message) {
  if (!condition) throw Error(message);
}

export function evidenceAsset(root, name, dataRoot = 'pm') {
  ensure(typeof name === 'string' && name.length <= 4096 && !name.includes('\0') && !name.includes('\\'), '截图路径无效');
  ensure(typeof dataRoot === 'string' && dataRoot && !path.isAbsolute(dataRoot) && !dataRoot.includes('\\'), '项目数据目录无效');
  ensure(!path.posix.isAbsolute(name), '截图路径无效');
  const parts = name.split('/');
  ensure(parts.every((part) => part && part !== '.' && part !== '..'), '截图路径无效');
  const hidden = parts.filter((part) => part.startsWith('.'));
  ensure(hidden.length <= 1 && (!hidden.length || hidden[0] === '.evidence'), '截图只能来自公开目录或 .evidence 通道');
  ensure(/\.png$/i.test(parts.at(-1)), '截图必须是 PNG');
  const prefix = [...dataRoot.split('/'), 'artifacts'];
  ensure(prefix.every((part) => part && part !== '.' && part !== '..'), '项目数据目录无效');
  ensure(parts.slice(0, prefix.length).join('/') === prefix.join('/'), '截图越界');
  const all = parts;
  let target = path.resolve(root);
  for (let index = 0; index < all.length; index++) {
    target = path.join(target, all[index]);
    let stat;
    try {
      stat = fs.lstatSync(target);
    } catch {
      throw Error('截图不存在');
    }
    ensure(!stat.isSymbolicLink(), '截图不能经过符号链接');
    if (index < all.length - 1) ensure(stat.isDirectory(), '截图目录无效');
    else ensure(stat.isFile() && stat.nlink === 1, '截图必须是普通文件');
  }
  const artifactRoot = path.resolve(root, dataRoot, 'artifacts');
  ensure(fs.realpathSync(target).startsWith(artifactRoot + path.sep), '截图越界');
  return target;
}
