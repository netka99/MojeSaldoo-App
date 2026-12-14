from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("customers", "0011_add_is_individual"),
    ]

    operations = [
        migrations.AddField(
            model_name="customer",
            name="crates_balance",
            field=models.IntegerField(
                default=0,
                help_text="Saldo skrzynek zwrotnych u klienta. Wartość dodatnia = skrzynki są u klienta.",
            ),
        ),
    ]
