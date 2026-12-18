const http = require('http');
const app = require('../lib/app');

const PORT = process.env.PORT || 3000;

http.createServer(app).listen(PORT, () => console.log('http://localhost:' + PORT));
