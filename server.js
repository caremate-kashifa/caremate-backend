
const express = require("express");
const cors = require("cors");

const app = express();

app.use(cors());
app.use(express.json());

app.get("/", (req, res) => {
  res.json({
    app: "CareMate",
    status: "Backend is running"
  });
});

app.post("/chat", (req, res) => {
  const message = req.body.message;

  if (!message || typeof message !== "string") {
    return res.status(400).json({
      error: "Please provide a message"
    });
  }

  res.json({
    reply: "CareMate received your message: " + message
  });
});

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log(`CareMate backend running on port ${PORT}`);
});
