'use strict';
const app = require('./src/app');
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Red Valor escuchando en el puerto ${PORT}`);
});
