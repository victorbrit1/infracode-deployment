'use strict';
function deployByApplicationId() {
  throw new Error('Use POST /api/applications/:id/deployments. Deploy direto foi desativado.');
}
module.exports = { deployByApplicationId };
