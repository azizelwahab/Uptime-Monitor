async function appendCheckResult(collection, result) {
  if (
    typeof result.checkId !== 'string' ||
    !result.checkId ||
    !(result.checkedAt instanceof Date) ||
    !Number.isFinite(result.checkedAt.getTime())
  ) {
    throw new TypeError('A check ID and valid checkedAt date are required');
  }
  try {
    await collection.insertOne({ ...result });
    return true;
  } catch (error) {
    if (error.code === 11000 && error.keyPattern?.checkId === 1) return false;
    throw error;
  }
}

module.exports = { appendCheckResult };
